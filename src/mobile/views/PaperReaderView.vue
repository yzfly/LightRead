<script setup lang="ts">
import SleepControls from '../../components/SleepControls.vue'
import { useListenCountdown } from '../../composables/useListenCountdown'
import { useSleepTimer } from '../../composables/useSleepTimer'
import { textLang } from '../../i18n/locale.ts'
import { useListeningSession } from '../../composables/useListeningSession'
import AppSelect from '../../components/AppSelect.vue'
import PdfPasswordPrompt from '../../components/PdfPasswordPrompt.vue'
import { usePdfPassword } from '../../composables/usePdfPassword'
import AppModal from '../components/AppModal.vue'
import PdfOcrDialog from '../../components/PdfOcrDialog.vue'
import { usePdfEbookEntry } from '../../composables/usePdfEbook'
import { AutoScrollClock, ScrollAccumulator } from '../../services/autoScroll'
import { AUTO_SPEED_LEVELS, AUTO_SPEED_STEPS, speedPosition, secondsAtPosition } from '../../services/autoReadSpeed'
import LevelSlider from '../../components/LevelSlider.vue'
import { MQ, useMediaQuery } from '../../composables/useMediaQuery'
import { createDoubleTap, tapZone } from '../../services/readerTapZone'
import { TTS_RATE_MAX, TTS_RATE_MIN, TTS_RATE_MINOR_STOPS, TTS_RATE_STOPS, rateText } from '../../services/ttsRate'
import { pingUsage } from '../../services/usageStats'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { setVolumeKeyHandler } from '../../services/systemBars.ts'
import { setListenMediaKeyHandler } from '../services/listenKeepAlive'
import { useListenKeepAlive } from '../composables/useListenKeepAlive.ts'
import { sleep } from '../../services/audioQueue.ts'
import { useRoute, useRouter } from 'vue-router'
import { getStorage, isTauri, type BookMeta, type AnnotationRec } from '../../storage'
import { HIGHLIGHT_TEXT_MAX } from '../../services/annotationContext.ts'
import { useNotesTools } from '../../composables/useNotesTools.ts'
import { pdfNoteSource } from '../../services/notesImport'
import NotesImportButton from '../../components/NotesImportButton.vue'
import NotesExportDialog from '../../components/NotesExportDialog.vue'
import QuoteCardDialog from '../../components/QuoteCardDialog.vue'
import {
  extractParagraphsFromItems,
  extractParagraphsLooseFromItems,
  restorePlaceholders,
  type PaperParagraph,
} from '../../services/paperText'
import { translatePage, cachedTranslation } from '../../services/paperTranslate'
import { aiConfigured, aiNotReadyText, chatStream, explainPrompt, readerSystemPrompt, type AiMessage } from '../../services/ai'
import { placeSelectionCard, withInitialPrompt, type CardPlacement } from '../../services/explainPrompt'
import { chatPlainText } from '../../services/chatMarkdown'
import { aiErrorText } from '../../services/aiErrorCore'
import {
  PdfiumDoc,
  PdfEngineError, PdfTooLargeError,
  PdfPasswordError,
  hitBoundary,
  rangeRects,
  rangeText,
  wordRange,
  textRuns,
} from '../../services/pdfium'
import { pdfSpeechText } from '../../services/pdfSpeechText'
import { blobPdfData, largeStoredPdf } from '../../services/pdfSource'
import { initMupdf } from '../../services/mupdf'
import { PdfRenderClient, paintRenderedPage } from '../../services/pdfRender/client'
import { openPdfDocument, rasterPage } from '../../services/pdfRender/raster'
import { PAGE_BITMAP_BUDGET, pageWindow } from '../../services/pdfRender/budget'
import { isWasmCrash } from '../../services/wasmCrash'
import { exportDiagnostics, logEvent, requestCommunityFocus } from '../../services/diagnostics'
import { importFile } from '../../services/importer'
import { detectFormat } from '../../services/format'
import { FONT_FAMILIES, HIGHLIGHT_COLORS, READER_THEME_CHOICES, resolveReaderColors } from '../../services/readerTheme'
import { resolvedTheme } from '../../services/appearance'
import { injectFontIntoDoc } from '../../services/fonts'
import { readerFontChoice } from '../services/fontResources'
import {
  INSTALL_CMD,
  babeldocStatus,
  babeldocSupported,
  babeldocUsableProvider,
  type BabeldocStatus,
} from '../../services/babeldoc'
import {
  babeldocTaskActive,
  startBabeldocTask,
} from '../../services/babeldocTask'
import {
  buildBabeldocContextPrompt,
  extractAbstractCandidate,
  loadPaperTranslationContext,
  PAPER_CONTEXT_REFERENCE_CHAR_LIMIT,
  PAPER_CONTEXT_SOURCE_CHAR_LIMIT,
  savePaperTranslationContext,
  type ApprovedPaperTranslationContext,
} from '../../services/paperTranslationContext'
import { generatePaperTranslationContext } from '../../services/paperTranslationContextGeneration'
import {
  BABELDOC_TARGET_LANGUAGES,
  loadBabeldocTargetLanguage,
  resolveBabeldocTargetLanguage,
  saveBabeldocTargetLanguage,
  type BabeldocTargetLanguageCode,
} from '../../services/babeldocLanguages'
import { useLibrary } from '../../stores/library'
import { useSettings } from '../../stores/settings'
import { useReadingTimer } from '../../composables/useReadingTimer'
import { usePortraitView } from '../../composables/usePortraitView'
import { effectivePdfLayout } from '../../services/portraitLayout'
import { toast } from '../../services/toast'
import { hideOneHandTip, showOneHandTip } from '../services/oneHandTip'
import { printPdf, revealStoredBook, savePdfAs } from '../../services/pdfFileActions'
import {
  listenErrorKey,
  speakText,
  prefetchSpeech,
  stopSpeech,
  pauseSpeech,
  resumeSpeech,
  resetEdgeFailure,
  systemSpeechAvailable,
} from '../services/tts'
import { edgeAvailable } from '../../services/edgeTts'
import VoicePickerSheet from '../components/VoicePickerSheet.vue'
import { useVoiceSummary } from '../composables/useVoiceSummary'
import {
  dispatchPdfReaderShortcut,
  getPdfShortcutHelpRows,
  shouldClearCopiedSelection,
  type PdfReaderShortcutCommandId,
} from '../../services/keyboardShortcuts'
import TocList, { type TocItem } from '../../components/TocList.vue'
import PaperAgentSidebar from '../../components/PaperAgentSidebar.vue'
import ChatMarkdown from '../../components/ChatMarkdown.vue'
import { paperAgentRuntimeAvailable } from '../../services/paperAgent.ts'
import { defaultPdfView, pdfOpenView } from '../../services/pdfReflow/viewMode'
import { t } from '../../i18n'

const route = useRoute()
const router = useRouter()
const library = useLibrary()
const settings = useSettings()
const bookId = String(route.params.id)
const pdfPassword = usePdfPassword(bookId)
const passwordPrompt = pdfPassword.prompt
/** 打开密码, MuPDF 渲染时也要用 */
let renderPassword = ''

const meta = ref<BookMeta>()
const loading = ref(true)
const error = ref('')
const pageCount = ref(0)
const currentPage = ref(1)
const pageInput = ref('1')
const scroller = ref<HTMLElement>()
const pagedBox = ref<HTMLElement>()
const rightPane = ref<HTMLElement>()
const thumbnailScroller = ref<HTMLElement>()
const pdfOpenInput = ref<HTMLInputElement>()
let openingPdf = false
let readerAlive = true

/** PDFium 交互引擎：几何选择、链接、目录、文本与段落提取。 */
let pdm: PdfiumDoc | null = null
/** MuPDF 只负责可见位图；交互能力继续由 PDFium 提供。 */
let renderBytes: Uint8Array | null = null
/** 页面栅格化 Worker; 起不来时为 null, 改在主线程用 renderBytes 画 */
let pageRenderer: PdfRenderClient | null = null
/** 原始文件供打印、另存为与属性信息复用，不受渲染引擎消费影响。 */
let sourcePdfBlob: Blob | null = null
const sourcePdfSize = ref(0)
/** 大 PDF 打开时没有读整本: 打印、另存为、转电子书真用到时才读 */
async function sourceBlob(): Promise<Blob> {
  if (sourcePdfBlob) return sourcePdfBlob
  const blob = await (await getStorage()).getBookFile(bookId)
  return blob.slice(0, blob.size, 'application/pdf')
}
const sourcePdfVersion = ref('')
let mupdfDocPromise: Promise<any> | null = null
let mupdfRenderFailed = false
const pdfEngineCrashed = ref(false)

function goToCommunity() {
  requestCommunityFocus()
  void router.push({ path: '/settings', query: { section: 'about' } })
}

async function exportDiagnosticsFromError() {
  try {
    if (await exportDiagnostics()) toast(t('settings.diagnosticsExported'), 'success')
  } catch (e) {
    console.warn('export diagnostics failed', e)
    toast(t('settings.diagnosticsExportFailed'), 'error')
  }
}

function mupdfDoc(): Promise<any> {
  if (!mupdfDocPromise) {
    mupdfDocPromise = (async () => {
      if (!renderBytes) throw new Error('PDF render data unavailable')
      const mupdf = await initMupdf()
      const bytes = renderBytes
      renderBytes = null
      return openPdfDocument(mupdf, bytes, renderPassword)
    })()
  }
  return mupdfDocPromise
}
let saveTimer: ReturnType<typeof setTimeout> | undefined
let settleTimer: ReturnType<typeof setTimeout> | undefined
let resizeTimer: ReturnType<typeof setTimeout> | undefined
let resizeObserver: ResizeObserver | undefined
let scrollScheduled = false
let tocPositionScheduled = false

const { pingAuto: pingReadingAuto } = useReadingTimer(bookId, {
  foreground: () => readerVisible.value,
  listening: () => ttsState.value === 'playing' && !reconnecting.value,
})
// 翻页 (含自动阅读、跳转) 算作在读
// 页码变化也可能来自自动滚动, 按自动推进计; 手动滚动由 window 上的 wheel/touch 计入
watch(currentPage, () => pingReadingAuto())

const aiReady = computed(() => aiConfigured())
/** 归属: 论文/藏书 (藏书 PDF 也走本阅读器, 返回目标随归属) */
// kind 缺省是历史藏书记录；只有显式标记为 paper 才进入论文功能集。
const isPaper = computed(() => meta.value?.kind === 'paper')
const { kind: pdfKind, checking: checkingScan, scanFile, switchable: ebookSwitchable, detect: detectKind, switchToEbook, enter: enterEbook } = usePdfEbookEntry({
  bookId,
  file: () => (sourcePdfSize.value ? sourceBlob() : null),
  pages: () => pageCount.value,
  position: () => ({ page: currentPage.value, y: currentPageYFraction() }),
  active: () => readerAlive && readerVisible.value,
})
const backTarget = computed(() => (isPaper.value ? '/papers' : '/library'))
const backLabel = computed(() => (isPaper.value ? t('paper.backToPapers') : t('reader.backToLibrary')))
/** 幻灯片放映 (整页翻页 + 全屏); 放映时不受竖屏单页滚动约束 */
const presentationMode = ref(false)
/**
 * PDF 共用横竖屏默认预设, 手动选择逐项优先。放映临时固定单页翻页。
 */
const portraitView = usePortraitView()
const pdfEffective = computed(() => effectivePdfLayout({
  mode: presentationMode.value ? 'paged' : settings.pdfPrefs.mode,
  spreadMode: presentationMode.value ? 'single' : settings.pdfPrefs.spreadMode,
  portraitScroll: false,
  portrait: portraitView.value,
  presentation: presentationMode.value,
}))
/** 所有 PDF 共用阅读模式；v7 起默认连续滚动。 */
const mode = computed<'paged' | 'scroll'>(() => pdfEffective.value.mode)
const pdfLayout = computed(() => settings.pdf.layout)
const bookPaged = computed(() => pdfLayout.value === 'original' && mode.value === 'paged')
const spreadMode = computed(() => pdfEffective.value.spreadMode)
const scrollSpread = computed(() =>
  pdfLayout.value === 'original' && mode.value === 'scroll' && spreadMode.value !== 'single')

/* ================= 连续滚动渲染 (虚拟化: 只渲染视口附近页) ================= */

const SPREAD_GAP = 16
const NORMAL_SCROLL_PADDING = 28
/** 保留 / 预载窗口随一页位图的大小收放 (放大后一页上百 MB, 不能固定留 ±4 页) */
function renderWindow(pageNum = currentPage.value, scale = curScale.value) {
  const display = displaySizeOf(pageNum, scale)
  const outputScale = Math.min(DPR(), MAX_DIM / display.w, MAX_DIM / display.h)
  const bytes = display.w * outputScale * display.h * outputScale * 4
  return pageWindow(bytes, PAGE_BITMAP_BUDGET.app, scrollSpread.value ? 2 : 1)
}
/** PDF 坐标是 72 pt/in，CSS 的基准分辨率是 96 px/in。 */
const CSS_PX_PER_PT = 96 / 72
/** 必须使用完整设备像素比；截到 2 会让高 DPI 屏把位图再次放大。 */
const DPR = () => Math.max(window.devicePixelRatio || 1, 1)
/** 仅作为浏览器画布安全阈值；可覆盖桌面端 200% + 3x DPR 的常见页面。 */
const MAX_DIM = 8192

/** 页面尺寸；保留 baseDims 供译文镜像等只处理当前标准页的旧路径使用。 */
const baseDims = ref({ w: 612, h: 792 })
const pageDims = ref<Array<{ w: number; h: number }>>([])
/** 当前实际渲染缩放 */
const curScale = ref(1)
/** Sumatra 风格虚拟缩放：适合页面、适合宽度或固定百分比。 */
type PdfZoom = number | 'fit-page' | 'fit-width'
const LEGACY_ZOOM_KEY = 'lightread-paper-zoom'
const ZOOM_KEY = `lightread-pdf-zoom:${bookId}`
const restoredZoom = restoreZoom()
const zoomManual = ref(restoredZoom !== null)
const zoom = ref<PdfZoom>(restoredZoom ?? (settings.pdfPrefs.fit === 'fitW' ? 'fit-width' : 'fit-page'))
const scrollStartPadding = computed(() => typeof zoom.value === 'number' ? NORMAL_SCROLL_PADDING : 0)

function restoreZoom(): PdfZoom | null {
  const raw = localStorage.getItem(ZOOM_KEY) ?? localStorage.getItem(LEGACY_ZOOM_KEY)
  if (raw === 'fit-page' || raw === 'fit-width') return raw
  if (raw === 'fit') return 'fit-width'
  const n = raw ? parseFloat(raw) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/** UI 百分比转为 PDF 点到 CSS 像素的比例，与 SumatraPDF 的 DPI 换算一致。 */
function fixedZoomScale(value: number): number {
  return value * CSS_PX_PER_PT
}

function dimensionsOf(pageNum: number) {
  return pageDims.value[pageNum - 1] ?? baseDims.value
}

/**
 * 页面外框必须落在整数 CSS 像素上。否则 MuPDF 的整数 Pixmap 会被浏览器
 * 再插值一次；70% / 80% 等缩小档位发糊正是由此造成。
 */
function displaySizeOf(pageNum: number, scale = curScale.value) {
  const dims = dimensionsOf(pageNum)
  const w = Math.max(1, Math.round(dims.w * scale))
  const h = Math.max(1, Math.round(dims.h * scale))
  return { w, h, sx: w / dims.w, sy: h / dims.h }
}

const holderH = computed(() => displaySizeOf(currentPage.value).h)
const holderStyleFor = (pageNum: number) => {
  const size = displaySizeOf(pageNum)
  return { width: `${size.w}px`, height: `${size.h}px` }
}

/** 连续阅读也支持单页、对页与封面错位书籍视图。 */
const scrollPageGroups = computed<number[][]>(() => {
  const total = pageCount.value
  if (!total) return []
  if (!scrollSpread.value) return Array.from({ length: total }, (_, index) => [index + 1])
  const groups: number[][] = []
  let page = 1
  if (spreadMode.value === 'book') {
    groups.push([1])
    page = 2
  }
  while (page <= total) {
    groups.push(page + 1 <= total ? [page, page + 1] : [page])
    page += 2
  }
  return groups
})

const scrollGroupLayout = computed(() => {
  let top = scrollStartPadding.value
  return scrollPageGroups.value.map(pages => {
    const height = Math.max(...pages.map(page => displaySizeOf(page).h))
    const entry = { pages, top, height }
    top += height
    return entry
  })
})

const scrollPageLayout = computed(() => {
  const pages = Array.from({ length: pageCount.value }, () => ({ top: scrollStartPadding.value, height: 0 }))
  for (const group of scrollGroupLayout.value) {
    for (const page of group.pages) pages[page - 1] = { top: group.top, height: group.height }
  }
  return pages
})

const renderedScale = new Map<number, string>()
const rendering = new Set<number>()

function renderKeyFor(pageNum: number, scale: number) {
  const display = displaySizeOf(pageNum, scale)
  return `${settings.pdf.renderer}:${scale.toFixed(6)}:${DPR().toFixed(4)}:${display.w}x${display.h}`
}

function holderOf(num: number) {
  return paperRoot.value?.querySelector<HTMLElement>(`[data-page="${num}"]`) ?? null
}

function fitScale(kind: 'fit-page' | 'fit-width'): number {
  const box = scroller.value
  // 适配模式移除四周容器内边距，直接使用完整可视尺寸，避免页面外框留缝。
  const width = Math.max(box?.clientWidth ?? 800, 1)
  const height = Math.max(box?.clientHeight ?? 700, 1)
  const dims = pageDims.value.length ? pageDims.value : [baseDims.value]
  let scale = Math.min(...dims.map(page => kind === 'fit-page'
    ? height / page.h
    : width / page.w))
  if (kind === 'fit-width' && scrollSpread.value) {
    for (const group of scrollPageGroups.value) {
      const groupWidth = group.reduce((sum, page) => sum + dimensionsOf(page).w, 0)
      scale = Math.min(scale, Math.max(1, width - SPREAD_GAP * (group.length - 1)) / Math.max(1, groupWidth))
    }
  }
  return Number.isFinite(scale) ? scale : 1
}

/** 当前页所在的页组；双页按 1-2、3-4 … 配对。 */
function spreadOf(page: number): number[] {
  const clamped = Math.min(Math.max(1, page || 1), Math.max(1, pageCount.value))
  if (!bookPaged.value || spreadMode.value === 'single') return [clamped]
  if (spreadMode.value === 'book' && clamped === 1) return [1]
  const start = spreadMode.value === 'book'
    ? (clamped % 2 === 0 ? clamped : clamped - 1)
    : (clamped % 2 === 1 ? clamped : clamped - 1)
  return start + 1 <= pageCount.value ? [start, start + 1] : [start]
}

const pagedPages = computed(() => spreadOf(currentPage.value))
const atFirstPage = computed(() => pdfLayout.value === 'reflow'
  ? currentPage.value <= (reflowPages.value[0]?.page ?? 1)
  : currentPage.value <= 1)
const atLastPage = computed(() => pdfLayout.value === 'reflow'
  ? currentPage.value >= (reflowPages.value.at(-1)?.page ?? pageCount.value)
  : bookPaged.value
    ? pagedPages.value.at(-1) === pageCount.value
    : scrollSpread.value
      ? currentPage.value >= (scrollPageGroups.value.at(-1)?.[0] ?? pageCount.value)
      : currentPage.value >= pageCount.value)

/** 适宽严格铺满可视宽度，适高严格铺满可视高度；另一轴超出时交给滚动容器。 */
function pagedScale(): number {
  if (typeof zoom.value === 'number') return fixedZoomScale(zoom.value)
  const box = pagedBox.value
  const availW = Math.max(box?.clientWidth ?? 800, 1)
  const availH = Math.max(box?.clientHeight ?? 700, 1)
  const pages = pagedPages.value
  const dims = pages.map(dimensionsOf)
  const totalW = dims.reduce((sum, page) => sum + page.w, 0)
  const widthScale = Math.max(1, availW - SPREAD_GAP * (pages.length - 1)) / Math.max(1, totalW)
  if (zoom.value === 'fit-width') return widthScale
  const heightScale = Math.min(...dims.map(page => availH / Math.max(1, page.h)))
  return heightScale
}

/**
 * 整页位图 canvas：MuPDF 负责页面栅格化，按 CSS 缩放与完整 DPR 输出设备像素。
 * PDFium 仍负责所有交互几何；MuPDF 失败时无感回退 PDFium。
 */
async function renderBitmapCanvas(pageNum: number, scale: number): Promise<HTMLCanvasElement> {
  const dims = dimensionsOf(pageNum)
  const display = displaySizeOf(pageNum, scale)
  const outputScale = Math.min(DPR(), MAX_DIM / display.w, MAX_DIM / display.h)
  const targetW = Math.max(1, Math.round(display.w * outputScale))
  const targetH = Math.max(1, Math.round(display.h * outputScale))
  const canvas = document.createElement('canvas')
  canvas.style.width = `${display.w}px`
  canvas.style.height = `${display.h}px`

  if (settings.pdf.renderer === 'mupdf' && !mupdfRenderFailed) {
    const request = { page: pageNum - 1, targetW, targetH, pageW: dims.w, pageH: dims.h }
    try {
      if (pageRenderer) {
        // 栅格化在 Worker 里做, 主线程只上屏一次; 正在看的页插队, 预载页排队
        paintRenderedPage(canvas, await pageRenderer.render(request, { priority: pageNum === currentPage.value }))
        canvas.dataset.thread = 'worker'
      } else {
        const view = rasterPage(await initMupdf(), await mupdfDoc(), request)
        try {
          canvas.width = view.width
          canvas.height = view.height
          // 像素是 wasm 堆上的视图 (非共享内存)；putImageData 同步拷贝完成后再释放
          canvas.getContext('2d', { alpha: false })!
            .putImageData(new ImageData(view.pixels as Uint8ClampedArray<ArrayBuffer>, view.width, view.height), 0, 0)
        } finally {
          view.release()
        }
      }
      canvas.dataset.renderer = 'mupdf'
      return canvas
    } catch (e) {
      // 渲染途中离开了阅读页 (文档已关): 不是 MuPDF 坏了, 也不必回退, 交回空画布 (R3PRO-01)
      if (!pdm) return canvas
      mupdfRenderFailed = true
      pageRenderer?.close()
      pageRenderer = null
      console.warn('MuPDF render failed; falling back to PDFium', e)
      logEvent('warn', 'pdf', `mupdf render failed page=${pageNum} ${targetW}x${targetH}, falling back to pdfium`, e)
    }
  }

  if (!pdm) return canvas
  const img = pdm.renderToSize(pageNum - 1, targetW, targetH)
  canvas.width = img.width
  canvas.height = img.height
  canvas.getContext('2d')!.putImageData(img, 0, 0)
  canvas.dataset.renderer = 'pdfium'
  return canvas
}

async function renderScrollPage(num: number) {
  if (!pdm || num < 1 || num > pageCount.value || rendering.has(num)) return
  const holder = holderOf(num)
  if (!holder) return
  const scale = curScale.value
  const renderKey = renderKeyFor(num, scale)
  if (renderedScale.get(num) === renderKey) return
  rendering.add(num)
  try {
    const canvas = await renderBitmapCanvas(num, scale)
    if (scale !== curScale.value) return
    holder.querySelector('.p-canvas')?.replaceChildren(canvas)
    renderedScale.set(num, renderKey)
    renderPdmLinks(holder, num)
  } finally {
    rendering.delete(num)
  }
}

async function renderPaged() {
  if (!pdm || !pagedBox.value || !bookPaged.value) return
  const pages = pagedPages.value
  // WebKit 的 8px 滚动条会在适宽/适高切换后改变另一轴的 client 尺寸。
  // 先让 holder 尺寸收敛，再绘制 canvas，避免短暂出现 4px 边缝。
  for (let pass = 0; pass < 3; pass++) {
    const next = pagedScale()
    if (pass > 0 && Math.abs(next - curScale.value) < 0.001) break
    curScale.value = next
    await nextTick()
  }
  // 页组切换会创建新的 holder，不能沿用连续滚动视图的 DOM 渲染缓存。
  for (const page of pages) renderedScale.delete(page)
  await nextTick()
  await Promise.all(pages.map(async page => {
    // 模式切换时，旧滚动 holder 可能仍有同页渲染任务；等它收尾后再画入新 holder。
    while (rendering.has(page)) await new Promise(resolve => setTimeout(resolve, 0))
    await renderScrollPage(page)
  }))
  pagedBox.value.scrollTo({ top: 0, left: 0 })
}

async function pagedGoto(page: number) {
  const pages = spreadOf(page)
  const next = pages[0]
  pageInput.value = String(next)
  if (next === currentPage.value && pages.every(p => holderOf(p))) {
    await renderPaged()
    return
  }
  selection.value = null
  currentPage.value = next
  await nextTick()
  await renderPaged()
}

/**
 * 页面当前按哪种阅读方式 / 页布局排好的。生效值 (mode / spreadMode) 可能因旋转屏幕、
 * 放映进出等在别处改变, syncPdfLayout 比对二者, 只在不一致时重排一次 (幂等, 可重复调用)。
 * null 表示文档尚未完成首次排版。
 */
let laidOut: { mode: 'paged' | 'scroll'; spreadMode: 'single' | 'facing' | 'book' } | null = null
function markLaidOut() {
  laidOut = { mode: mode.value, spreadMode: spreadMode.value }
}

async function syncPdfLayout() {
  if (!laidOut) return
  const next = { mode: mode.value, spreadMode: spreadMode.value }
  if (next.mode === laidOut.mode && next.spreadMode === laidOut.spreadMode) return
  const modeChanged = next.mode !== laidOut.mode
  laidOut = next
  // 重排版式 (reflow) 不分翻页 / 滚动, 回到原版时按当时的生效值排
  if (pdfLayout.value !== 'original') return
  renderedScale.clear()
  await nextTick()
  if (modeChanged) {
    if (next.mode === 'paged') {
      await pagedGoto(currentPage.value)
    } else {
      attachScrollListener()
      await nextTick()
      await relayout(true)
      scrollGoto(currentPage.value)
      updateViewport()
    }
    observeActiveViewport()
  } else if (bookPaged.value) {
    currentPage.value = spreadOf(currentPage.value)[0]
    await renderPaged()
  } else {
    await relayout(true)
  }
}

/** 竖屏锁定中改翻页 / 双页: 照常保存, 但提示横屏后才生效 */
function noteLockedChoice() {
  if (pdfEffective.value.portraitLocked) toast(t('reader.portraitLockedToast'))
}

async function switchMode(next: 'paged' | 'scroll') {
  if (settings.pdf.mode === next && mode.value === next) { settings.setPdfPreference('mode', next); return }
  stopAutoRead()
  settings.setPdfPreference('mode', next)
  if (next === 'paged' && !zoomManual.value && zoom.value === 'fit-width') {
    zoom.value = settings.pdfPrefs.fit === 'fitH' ? 'fit-page' : 'fit-width'
  }
  if (mode.value !== next) noteLockedChoice()
  await syncPdfLayout()
}

async function setSpreadMode(next: 'single' | 'facing' | 'book') {
  settings.setPdfPreference('spreadMode', next)
  if (spreadMode.value !== next) noteLockedChoice()
  await syncPdfLayout()
}

// 屏幕旋转 / 窗口缩放 / 自动适配切换: 保留手动缩放, 按生效值重排并停在当前页
watch(() => `${mode.value}:${spreadMode.value}:${settings.pdfPrefs.fit}`, () => {
  if (presentationMode.value) return
  if (!zoomManual.value) zoom.value = settings.pdfPrefs.fit === 'fitW' ? 'fit-width' : 'fit-page'
  stopAutoRead()
  void syncPdfLayout()
})

async function setPagedFit(fit: 'fitH' | 'fitW') {
  settings.setPdfPreference('fit', fit)
  await applyZoom(fit === 'fitH' ? 'fit-page' : 'fit-width')
}

/** PDFium 链接层: 内链跳转 + 外链系统浏览器 */
function renderPdmLinks(holder: HTMLElement, num: number) {
  const host = holder.querySelector<HTMLElement>('.p-links')
  if (!host || !pdm) return
  host.replaceChildren()
  const display = displaySizeOf(num)
  for (const ln of pdm.links(num - 1)) {
    const el = document.createElement('a')
    el.className = 'p-link'
    el.style.left = `${ln.x * display.sx}px`
    el.style.top = `${ln.y * display.sy}px`
    el.style.width = `${ln.w * display.sx}px`
    el.style.height = `${ln.h * display.sy}px`
    if (ln.url) {
      el.title = ln.url
      el.addEventListener('click', e => {
        e.preventDefault()
        openExternal(ln.url!)
      })
    } else if (ln.destPage != null) {
      el.addEventListener('click', e => {
        e.preventDefault()
        pushBack()
        const targetScale = displaySizeOf(ln.destPage! + 1).sy
        gotoPage(ln.destPage! + 1, false, Math.max(0, (ln.destY ?? 0) * targetScale - 60))
      })
    }
    host.append(el)
  }
}

function evictFarPages(center: number) {
  const { keep } = renderWindow(center)
  for (const num of [...renderedScale.keys()]) {
    if (Math.abs(num - center) > keep) {
      const holder = holderOf(num)
      if (holder) {
        holder.querySelector('.p-canvas')?.replaceChildren()
        holder.querySelector('.p-links')?.replaceChildren()
      }
      renderedScale.delete(num)
    }
  }
}

function pageAtScrollOffset(viewportOffset: number): number {
  const el = scroller.value
  const layout = scrollGroupLayout.value
  if (!el || !layout.length) return 1
  const anchor = el.scrollTop + viewportOffset
  let lo = 0
  let hi = layout.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    const group = layout[mid]
    if (anchor > group.top + group.height) lo = mid + 1
    else hi = mid
  }
  return layout[lo]?.pages[0] ?? 1
}

function pageAtCenter(): number {
  return pageAtScrollOffset((scroller.value?.clientHeight ?? 0) / 2)
}

function updateViewport() {
  const cur = pageAtCenter()
  if (cur !== currentPage.value) currentPage.value = cur
  const activeGroup = scrollGroupLayout.value.findIndex(group => group.pages.includes(cur))
  const { ahead, behind } = renderWindow(cur)
  const nearby = scrollGroupLayout.value.slice(
    Math.max(0, activeGroup - behind),
    Math.min(scrollGroupLayout.value.length, activeGroup + ahead + 1),
  )
  // 当前页组立即渲染；相邻页组的预载放到后续宏任务里逐页进行，
  // 否则所有页面会挤在同一条微任务链里, 首页要等预载页全部栅格化后才能上屏。
  const active = scrollGroupLayout.value[activeGroup]
  if (active) for (const page of active.pages) renderScrollPage(page)
  schedulePrefetchRender(nearby.filter(group => group !== active).flatMap(group => group.pages))
  evictFarPages(cur)
}

const prefetchQueue: number[] = []
let prefetchDraining = false
function schedulePrefetchRender(pages: number[]) {
  for (const page of pages) if (!prefetchQueue.includes(page)) prefetchQueue.push(page)
  if (prefetchDraining || prefetchQueue.length === 0) return
  prefetchDraining = true
  const drain = () => {
    if (!readerAlive || prefetchQueue.length === 0) {
      prefetchDraining = false
      return
    }
    const page = prefetchQueue.shift()!
    // 用户已经滚远的页面不再预载, 交给下一次 updateViewport 决定。
    if (Math.abs(page - currentPage.value) > 8) {
      drain()
      return
    }
    // 每页之间让出主线程, 让首屏 paint / 滚动事件先执行。
    renderScrollPage(page)
      .catch(e => console.warn('prefetch render failed', e))
      .then(() => setTimeout(drain, 0))
  }
  setTimeout(drain, 0)
}

function onScroll() {
  if (scrollScheduled) return
  scrollScheduled = true
  requestAnimationFrame(() => {
    scrollScheduled = false
    updateViewport()
    updateCurrentTocPosition()
  })
}

let listenedScroller: HTMLElement | undefined
function attachScrollListener() {
  if (listenedScroller === scroller.value) return
  listenedScroller?.removeEventListener('scroll', onScroll)
  listenedScroller = scroller.value
  listenedScroller?.addEventListener('scroll', onScroll, { passive: true })
}

function observeActiveViewport() {
  if (!resizeObserver) return
  resizeObserver.disconnect()
  const viewport = pdfLayout.value === 'reflow'
    ? reflowScroller.value
    : bookPaged.value ? pagedBox.value : scroller.value
  if (viewport) resizeObserver.observe(viewport)
}

function pageTop(n: number): number {
  return scrollPageLayout.value[n - 1]?.top ?? scrollStartPadding.value
}

function scrollGoto(n: number, smooth = false, yOffsetPx = 0) {
  const clamped = Math.min(Math.max(1, n || 1), pageCount.value)
  scroller.value?.scrollTo({ top: Math.max(0, pageTop(clamped) + yOffsetPx), behavior: smooth ? 'smooth' : 'auto' })
}

function gotoPage(n: number, smooth = false, yOffsetPx = 0) {
  if (pdfLayout.value === 'reflow') reflowGoto(n, smooth)
  else if (bookPaged.value) void pagedGoto(n)
  else scrollGoto(n, smooth, yOffsetPx)
}

async function applyZoom(next: PdfZoom, remember = true) {
  zoom.value = next
  if (remember) {
    zoomManual.value = true
    localStorage.setItem(ZOOM_KEY, String(next))
  }
  // 先让适配模式的无边距样式生效，再读取 clientWidth/clientHeight 计算精确倍率。
  await nextTick()
  if (bookPaged.value) {
    renderedScale.clear()
    await renderPaged()
  } else {
    await relayout(true)
  }
}

function zoomStep(dir: 1 | -1) {
  const cur = typeof zoom.value === 'number' ? zoom.value : curScale.value / CSS_PX_PER_PT
  const fuzz = 0.0001
  const next = dir > 0
    ? SUMATRA_ZOOM_LEVELS.find(level => level > cur + fuzz) ?? SUMATRA_ZOOM_LEVELS.at(-1)!
    : [...SUMATRA_ZOOM_LEVELS].reverse().find(level => level < cur - fuzz) ?? SUMATRA_ZOOM_LEVELS[0]
  void applyZoom(next)
}

/** SumatraPDF 的离散缩放阶梯；当前整页 Canvas 的安全上限为 400%。 */
const SUMATRA_ZOOM_LEVELS = [0.0833, 0.125, 0.18, 0.25, 0.3333, 0.5, 0.6667, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const ZOOM_PRESETS = [0.125, 0.25, 0.5, 0.6667, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const zoomMenu = ref(false)

function pickZoom(z: PdfZoom) {
  zoomMenu.value = false
  void applyZoom(z)
}

function zoomPercentLabel(value: number) {
  const percent = value * 100
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2).replace(/0+$/, '')}%`
}

const isMacPlatform = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
const primaryShortcutLabel = isMacPlatform ? '⌘' : 'Ctrl'
const shortcutsOpen = ref(false)
const shortcutMenu = ref<HTMLElement>()
const shortcutRows = computed(() => getPdfShortcutHelpRows({
  isPaper: isPaper.value,
  pdfLayout: pdfLayout.value,
}, isMacPlatform).map(row => ({ ...row, label: t(row.labelKey) })))

function changeReaderZoom(dir: 1 | -1) {
  zoomMenu.value = false
  if (pdfLayout.value === 'reflow') {
    settings.setReaderPreference('fontSize', Math.min(36, Math.max(12, settings.readerPrefs.fontSize + dir * 2)))
  } else {
    zoomStep(dir)
  }
}

function resetReaderZoom() {
  zoomMenu.value = false
  if (pdfLayout.value === 'reflow') settings.setReaderPreference('fontSize', 18)
  else void applyZoom('fit-page')
}

async function toggleShortcutGuide() {
  shortcutsOpen.value = !shortcutsOpen.value
  zoomMenu.value = false
  typographyOpen.value = false
  if (shortcutsOpen.value) {
    await nextTick()
    shortcutMenu.value?.focus()
  }
}

function onShortcutGuideKeydown(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.key === 'Escape') {
    event.preventDefault()
    shortcutsOpen.value = false
  }
}

/* ---- 文件操作 / 属性 / 全屏 / 幻灯片 ---- */
const paperRoot = ref<HTMLElement>()
const moreMenu = ref(false)
const propertiesOpen = ref(false)
const isFullscreen = ref(false)
let fullscreenWindowUnlisten: (() => void) | undefined
let presentationRestore: {
  mode: 'paged' | 'scroll'
  spreadMode: 'single' | 'facing' | 'book'
  zoom: PdfZoom
  wasFullscreen: boolean
} | null = null

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return t('reader.unknown')
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

function formatPdfDate(value: string): string {
  if (!value) return ''
  const match = value.match(/D:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/)
  if (!match) return value
  const [, year, month = '01', day = '01', hour = '00', minute = '00'] = match
  return `${year}-${month}-${day} ${hour}:${minute}`
}

const propertyRows = computed(() => {
  const first = dimensionsOf(1)
  const mmW = first.w / 72 * 25.4
  const mmH = first.h / 72 * 25.4
  const value = (tag: string) => pdm?.meta(tag) || ''
  return [
    { label: t('reader.fileName'), value: meta.value?.fileName || t('reader.unknown') },
    { label: t('reader.fileSize'), value: formatBytes(sourcePdfSize.value) },
    { label: t('reader.pdfVersion'), value: sourcePdfVersion.value || t('reader.unknown') },
    { label: t('reader.pageCount'), value: String(pageCount.value) },
    { label: t('reader.pageSize'), value: `${mmW.toFixed(1)} × ${mmH.toFixed(1)} mm · ${Math.round(first.w)} × ${Math.round(first.h)} pt` },
    { label: t('reader.documentTitle'), value: value('Title') || meta.value?.title || t('reader.unknown') },
    { label: t('reader.documentAuthor'), value: value('Author') || meta.value?.author || t('reader.unknown') },
    { label: t('reader.subject'), value: value('Subject') },
    { label: t('reader.keywords'), value: value('Keywords') },
    { label: t('reader.creator'), value: value('Creator') },
    { label: t('reader.producer'), value: value('Producer') },
    { label: t('reader.createdAt'), value: formatPdfDate(value('CreationDate')) },
    { label: t('reader.modifiedAt'), value: formatPdfDate(value('ModDate')) },
  ].filter(row => row.value)
})

async function printDocument() {
  moreMenu.value = false
  if (!sourcePdfSize.value) return
  try {
    await printPdf(await sourceBlob())
    toast(t('reader.printOpened'), 'success')
  } catch {
    toast(t('reader.printFailed'), 'error')
  }
}

async function saveDocumentAs() {
  moreMenu.value = false
  if (!sourcePdfSize.value) return
  try {
    const saved = await savePdfAs(await sourceBlob(), meta.value?.fileName || meta.value?.title || 'document.pdf')
    if (saved) toast(t('reader.savedAs'), 'success')
  } catch (error: any) {
    toast(t('reader.saveFailed', { msg: error?.message ?? error }), 'error', 5000)
  }
}

function choosePdfToOpen() {
  if (!openingPdf) pdfOpenInput.value?.click()
}

function isCurrentReaderRequest(initiatingRoute: string): boolean {
  return readerAlive && router.currentRoute.value.fullPath === initiatingRoute
}

async function onPdfOpenPicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (detectFormat(file.name) !== 'pdf') {
    toast(t('reader.openPdfOnly'), 'error', 5000)
    return
  }
  if (openingPdf) return
  openingPdf = true
  const initiatingRoute = router.currentRoute.value.fullPath
  const collectionRoute = backTarget.value
  const collectionFullPath = router.resolve(collectionRoute).fullPath
  const kind = isPaper.value ? 'paper' : 'book'
  try {
    let probe: PdfiumDoc | null = null
    try {
      probe = await PdfiumDoc.open(await blobPdfData(file))
    } catch (e) {
      // 有打开密码的文件照常导入, 进阅读页再输密码
      if (!(e instanceof PdfPasswordError)) throw e
    } finally {
      probe?.close()
    }
    if (!isCurrentReaderRequest(initiatingRoute)) return

    const result = await importFile(file, '本地导入', {
      kind,
    })
    if (!isCurrentReaderRequest(initiatingRoute)) return
    if (!result.ok || !result.bookId) throw new Error(result.error || t('reader.openPdfFailed'))
    await library.refresh()
    if (!isCurrentReaderRequest(initiatingRoute)) return
    await router.replace(collectionRoute)
    if (router.currentRoute.value.fullPath !== collectionFullPath) return
    await router.push(`/read-paper/${result.bookId}`)
  } catch (error: any) {
    if (isCurrentReaderRequest(initiatingRoute)) {
      toast(t('reader.openPdfFailedWithMessage', { msg: error?.message ?? error }), 'error', 5000)
    }
  } finally {
    openingPdf = false
  }
}

/** 当前页内阅读到的高度 (占页高的比例), 供切到电子书形态时对齐到段 */
function currentPageYFraction(): number {
  const el = scroller.value
  if (!el || bookPaged.value) return 0
  const page = currentPage.value
  const h = (pageDims.value[page - 1]?.h ?? 0) * curScale.value
  if (!h) return 0
  return Math.min(1, Math.max(0, (el.scrollTop - pageTop(page)) / h))
}

async function openDocumentFolder() {
  moreMenu.value = false
  if (!meta.value) return
  if (!isTauri()) {
    toast(t('reader.openFolderWebHint'), 'error', 5000)
    return
  }
  try {
    await revealStoredBook(meta.value)
  } catch {
    toast(t('reader.openFolderFailed'), 'error', 5000)
  }
}

function openProperties() {
  moreMenu.value = false
  propertiesOpen.value = true
}

async function setFullscreen(enabled: boolean) {
  const el = paperRoot.value as any
  try {
    if (enabled) {
      if (document.fullscreenElement) return
      if (el?.requestFullscreen) await el.requestFullscreen()
      else if (el?.webkitRequestFullscreen) await el.webkitRequestFullscreen()
      else throw new Error('no element fullscreen')
    } else if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      throw new Error('no document fullscreen')
    }
    isFullscreen.value = enabled
  } catch {
    // WKWebView 元素全屏不可用时退回无边框窗口全屏。
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().setFullscreen(enabled)
      isFullscreen.value = enabled
    } catch { /* Web 端且元素全屏失败: 忽略 */ }
  }
}

async function toggleFullscreen() {
  if (presentationMode.value) {
    await exitPresentation()
    return
  }
  await setFullscreen(!isFullscreen.value)
}

async function enterPresentation() {
  moreMenu.value = false
  if (presentationMode.value) return
  // 记下用户保存的设置 (而非竖屏下的生效值), 退出放映时原样恢复
  presentationRestore = {
    mode: settings.pdf.mode,
    spreadMode: settings.pdf.spreadMode,
    zoom: zoom.value,
    wasFullscreen: isFullscreen.value,
  }
  presentationMode.value = true
  // 放映不受竖屏锁定: 先按解除锁定后的生效值排好, 下面再切到整页单页
  await syncPdfLayout()
  if (pdfLayout.value === 'reflow') await switchPdfLayout('original')
  if (mode.value !== 'paged') await switchMode('paged')
  if (spreadMode.value !== 'single') await setSpreadMode('single')
  await applyZoom('fit-page', false)
  if (!isFullscreen.value) await setFullscreen(true)
}

async function exitPresentation(exitFullscreen = true) {
  if (!presentationMode.value) return
  const restore = presentationRestore
  presentationMode.value = false
  presentationRestore = null
  if (exitFullscreen && !restore?.wasFullscreen && isFullscreen.value) {
    await setFullscreen(false)
  }
  if (!restore) {
    await syncPdfLayout()
    return
  }
  stopAutoRead()
  settings.pdf.mode = restore.mode
  settings.pdf.spreadMode = restore.spreadMode
  // 竖屏锁定会在这里重新生效
  await syncPdfLayout()
  await applyZoom(restore.zoom, false)
}

function onFullscreenChange() {
  const active = Boolean(document.fullscreenElement)
  const wasFullscreen = isFullscreen.value
  isFullscreen.value = active
  if (wasFullscreen && !active && presentationMode.value) void exitPresentation(false)
}

let relayoutSession = 0

/** 重算缩放并保持当前页锚点 (页内比例) */
async function relayout(force = false) {
  const el = scroller.value
  if (!el) return
  const next = typeof zoom.value === 'number' ? fixedZoomScale(zoom.value) : fitScale(zoom.value)
  if (!force && Math.abs(next - curScale.value) < 0.001) return
  const session = ++relayoutSession
  const anchorPage = currentPage.value
  const anchorHeight = displaySizeOf(anchorPage).h
  const frac = anchorHeight ? (el.scrollTop - pageTop(anchorPage)) / anchorHeight : 0
  for (let pass = 0; pass < 3; pass++) {
    const settled = typeof zoom.value === 'number' ? fixedZoomScale(zoom.value) : fitScale(zoom.value)
    if (pass > 0 && Math.abs(settled - curScale.value) < 0.001) break
    curScale.value = settled
    renderedScale.clear()
    await nextTick()
    if (session !== relayoutSession) return
  }
  scrollGoto(anchorPage, false, frac * displaySizeOf(anchorPage).h)
  updateViewport()
}

/* ================= 页码 / 进度 ================= */

watch(currentPage, cur => {
  pageInput.value = String(cur)
  clearTimeout(settleTimer)
  settleTimer = setTimeout(onPageSettled, 600)
})

function onPageSettled() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    library.saveProgress(bookId, String(currentPage.value), pageCount.value ? currentPage.value / pageCount.value : 0)
  }, 400)
}

function jumpTo() {
  const raw = pageInput.value.trim()
  const n = Number(raw)
  if (raw && Number.isSafeInteger(n) && pageCount.value > 0) {
    const target = Math.min(Math.max(n, 1), pageCount.value)
    // Re-entering the current page does not trigger the currentPage watcher.
    // Normalize the input itself so clamped values never remain as 0 / -1.
    pageInput.value = String(target)
    gotoPage(target)
  } else {
    pageInput.value = String(currentPage.value)
  }
}

function prevPage() {
  if (pdfLayout.value === 'reflow') reflowStep(-1)
  else if (bookPaged.value) void pagedGoto(pagedPages.value[0] - 1)
  else if (scrollSpread.value) {
    const index = scrollPageGroups.value.findIndex(group => group.includes(currentPage.value))
    const target = scrollPageGroups.value[Math.max(0, index - 1)]?.[0]
    if (target) scrollGoto(target, true)
  } else scrollGoto(currentPage.value - 1, true)
}
function nextPage() {
  if (pdfLayout.value === 'reflow') {
    reflowStep(1)
  } else if (bookPaged.value) {
    const next = (pagedPages.value.at(-1) ?? currentPage.value) + 1
    if (next <= pageCount.value) void pagedGoto(next)
  } else if (scrollSpread.value) {
    const index = scrollPageGroups.value.findIndex(group => group.includes(currentPage.value))
    const target = scrollPageGroups.value[Math.min(scrollPageGroups.value.length - 1, index + 1)]?.[0]
    if (target) scrollGoto(target, true)
  } else {
    scrollGoto(currentPage.value + 1, true)
  }
}

/* ================= 跳转返回 (引文 / 目录跳转后回到原位) ================= */

const backStack = ref<number[]>([])
const forwardStack = ref<number[]>([])

function pushBack() {
  const position = currentNavPosition()
  if (position == null) return
  backStack.value.push(position)
  if (backStack.value.length > 20) backStack.value.shift()
  forwardStack.value = []
}

function currentNavPosition(): number | null {
  if (bookPaged.value) return -currentPage.value
  if (pdfLayout.value === 'reflow') return reflowScroller.value?.scrollTop ?? null
  return scroller.value?.scrollTop ?? null
}

function restoreNavPosition(position: number) {
  if (position < 0) gotoPage(-position)
  else if (pdfLayout.value === 'reflow') reflowScroller.value?.scrollTo({ top: position })
  else scroller.value?.scrollTo({ top: position })
}

function goBack() {
  const position = backStack.value.pop()
  const current = currentNavPosition()
  if (position == null || current == null) return
  forwardStack.value.push(current)
  restoreNavPosition(position)
}

function goForward() {
  const position = forwardStack.value.pop()
  const current = currentNavPosition()
  if (position == null || current == null) return
  backStack.value.push(current)
  restoreNavPosition(position)
}

async function openExternal(url: string) {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

/* ================= 目录 (PDF 内嵌大纲) ================= */

const tocOpen = ref(false)
const thumbnailOpen = ref(false)
const annoOpen = ref(false)
const tocItems = ref<TocItem[]>([])
const currentTocPage = ref(1)
const currentTocOffsetPt = ref(0)
const drawerOpen = computed(() => tocOpen.value || thumbnailOpen.value || annoOpen.value)

interface TocDestination {
  href: string
  page: number
  y: number
}

function tocDestinationOf(href: string): TocDestination | null {
  const [pageText, yText] = href.split('|')
  const page = Number.parseInt(pageText, 10)
  if (!Number.isFinite(page)) return null
  const parsedY = Number.parseFloat(yText ?? '')
  return { href, page, y: Number.isFinite(parsedY) ? Math.max(0, parsedY) : 0 }
}

function flattenTocDestinations(items: TocItem[]): TocDestination[] {
  const destinations: TocDestination[] = []
  for (const item of items) {
    if (item.href) {
      const destination = tocDestinationOf(item.href)
      if (destination) destinations.push(destination)
    }
    if (item.subitems?.length) destinations.push(...flattenTocDestinations(item.subitems))
  }
  return destinations
}

const tocDestinations = computed(() => flattenTocDestinations(tocItems.value))
const currentTocHref = computed(() => {
  const currentPosition = { page: currentTocPage.value, y: currentTocOffsetPt.value }
  let active: TocDestination | undefined
  for (const destination of tocDestinations.value) {
    const isReached = destination.page < currentPosition.page
      || (destination.page === currentPosition.page && destination.y <= currentPosition.y)
    if (!isReached) continue
    if (
      !active
      || destination.page > active.page
      || (destination.page === active.page && destination.y >= active.y)
    ) active = destination
  }
  return active?.href
})

function updateCurrentTocPosition() {
  if (!tocOpen.value) return
  if (pdfLayout.value === 'reflow') {
    currentTocPage.value = currentPage.value
    currentTocOffsetPt.value = 0
    return
  }
  const viewport = bookPaged.value ? pagedBox.value : scroller.value
  if (!viewport) {
    currentTocPage.value = currentPage.value
    currentTocOffsetPt.value = 0
    return
  }
  const viewportRect = viewport.getBoundingClientRect()
  const focusY = viewportRect.top + Math.min(60, viewportRect.height / 2)
  const page = bookPaged.value ? currentPage.value : pageAtScrollOffset(focusY - viewportRect.top)
  const holder = holderOf(page)
  currentTocPage.value = page
  if (!holder) {
    currentTocOffsetPt.value = 0
    return
  }
  const holderRect = holder.getBoundingClientRect()
  const offsetPx = Math.min(Math.max(0, focusY - holderRect.top), holderRect.height)
  currentTocOffsetPt.value = offsetPx / displaySizeOf(page).sy
}

function scheduleCurrentTocPositionUpdate() {
  if (tocPositionScheduled) return
  tocPositionScheduled = true
  requestAnimationFrame(() => {
    tocPositionScheduled = false
    updateCurrentTocPosition()
  })
}

type DrawerTab = 'toc' | 'thumbnails' | 'annotations'

function closeDrawer() {
  tocOpen.value = false
  thumbnailOpen.value = false
  annoOpen.value = false
}

function setDrawerTab(tab: DrawerTab) {
  tocOpen.value = tab === 'toc'
  thumbnailOpen.value = tab === 'thumbnails'
  annoOpen.value = tab === 'annotations'
}

function toggleDrawerTab(tab: DrawerTab) {
  const isOpen = tab === 'toc' ? tocOpen.value : tab === 'thumbnails' ? thumbnailOpen.value : annoOpen.value
  if (isOpen) closeDrawer()
  else setDrawerTab(tab)
}

/* ================= 页面缩略图 ================= */

const THUMB_MAX_WIDTH = 210
const THUMB_MAX_HEIGHT = 260
const THUMB_CACHE_LIMIT = 56
const thumbnailRendered = new Set<number>()
const thumbnailQueued = new Set<number>()
const thumbnailLastUsed = new Map<number, number>()
const thumbnailQueue: number[] = []
let thumbnailObserver: IntersectionObserver | null = null
let thumbnailWorkerActive = false

function thumbnailSizeOf(pageNum: number) {
  const dims = dimensionsOf(pageNum)
  const scale = Math.min(THUMB_MAX_WIDTH / dims.w, THUMB_MAX_HEIGHT / dims.h)
  return {
    w: Math.max(1, Math.round(dims.w * scale)),
    h: Math.max(1, Math.round(dims.h * scale)),
  }
}

function thumbnailFrameStyle(pageNum: number) {
  const size = thumbnailSizeOf(pageNum)
  return { width: `${size.w}px`, height: `${size.h}px` }
}

function thumbnailHolderOf(pageNum: number) {
  return thumbnailScroller.value?.querySelector<HTMLElement>(`[data-thumbnail-page="${pageNum}"]`) ?? null
}

function trimThumbnailCache() {
  if (thumbnailRendered.size <= THUMB_CACHE_LIMIT) return
  const protectedStart = Math.max(1, currentPage.value - 8)
  const protectedEnd = Math.min(pageCount.value, currentPage.value + 8)
  const candidates = [...thumbnailRendered]
    .filter(page => page < protectedStart || page > protectedEnd)
    .sort((a, b) => (thumbnailLastUsed.get(a) ?? 0) - (thumbnailLastUsed.get(b) ?? 0))

  while (thumbnailRendered.size > THUMB_CACHE_LIMIT && candidates.length) {
    const page = candidates.shift()!
    const holder = thumbnailHolderOf(page)
    holder?.querySelector('.thumbnail-canvas')?.replaceChildren()
    holder?.classList.remove('thumbnail-ready')
    thumbnailRendered.delete(page)
    thumbnailLastUsed.delete(page)
    if (holder && thumbnailOpen.value) thumbnailObserver?.observe(holder)
  }
}

async function drainThumbnailQueue() {
  if (thumbnailWorkerActive) return
  thumbnailWorkerActive = true
  try {
    while (thumbnailQueue.length && pdm) {
      const pageNum = thumbnailQueue.shift()!
      thumbnailQueued.delete(pageNum)
      if (thumbnailRendered.has(pageNum)) continue
      // 每页之间让出一帧，快速滚动缩略图时不会阻塞正文与工具栏交互。
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      if (!thumbnailOpen.value || !pdm) continue
      const holder = thumbnailHolderOf(pageNum)
      const slot = holder?.querySelector<HTMLElement>('.thumbnail-canvas')
      if (!holder || !slot) continue
      try {
        const size = thumbnailSizeOf(pageNum)
        // Retina 下保留清晰度，同时限制后台缩略图的长期内存占用。
        const outputScale = Math.min(DPR(), 1.5)
        const image = pdm.renderToSize(
          pageNum - 1,
          Math.max(1, Math.round(size.w * outputScale)),
          Math.max(1, Math.round(size.h * outputScale)),
        )
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        canvas.style.width = `${size.w}px`
        canvas.style.height = `${size.h}px`
        canvas.setAttribute('aria-hidden', 'true')
        canvas.getContext('2d', { alpha: false })!.putImageData(image, 0, 0)
        slot.replaceChildren(canvas)
        holder.classList.add('thumbnail-ready')
        thumbnailRendered.add(pageNum)
        thumbnailLastUsed.set(pageNum, performance.now())
        thumbnailObserver?.unobserve(holder)
        trimThumbnailCache()
      } catch (e) {
        holder.classList.add('thumbnail-failed')
        console.warn(`thumbnail render failed for page ${pageNum}:`, e)
      }
    }
  } finally {
    thumbnailWorkerActive = false
  }
}

function queueThumbnail(pageNum: number, priority = false) {
  if (
    !pdm
    || pageNum < 1
    || pageNum > pageCount.value
    || thumbnailRendered.has(pageNum)
    || thumbnailQueued.has(pageNum)
  ) return
  thumbnailQueued.add(pageNum)
  if (priority) thumbnailQueue.unshift(pageNum)
  else thumbnailQueue.push(pageNum)
  void drainThumbnailQueue()
}

function setupThumbnailObserver() {
  thumbnailObserver?.disconnect()
  const root = thumbnailScroller.value
  if (!root || !thumbnailOpen.value) return
  thumbnailObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const pageNum = Number((entry.target as HTMLElement).dataset.thumbnailPage)
      if (Number.isFinite(pageNum)) queueThumbnail(pageNum)
    }
  }, { root, rootMargin: '420px 0px', threshold: 0.01 })
  root.querySelectorAll<HTMLElement>('[data-thumbnail-page]').forEach(holder => {
    const pageNum = Number(holder.dataset.thumbnailPage)
    if (!thumbnailRendered.has(pageNum)) thumbnailObserver?.observe(holder)
  })
}

function scrollActiveThumbnailIntoView() {
  if (!thumbnailOpen.value) return
  setupThumbnailObserver()
  const holder = thumbnailHolderOf(currentPage.value)
  holder?.scrollIntoView({ block: 'nearest' })
  queueThumbnail(currentPage.value, true)
}

function thumbnailNavigate(pageNum: number) {
  thumbnailLastUsed.set(pageNum, performance.now())
  pushBack()
  gotoPage(pageNum)
}

watch(thumbnailOpen, open => {
  if (open) {
    void nextTick(scrollActiveThumbnailIntoView)
  } else {
    thumbnailObserver?.disconnect()
    thumbnailQueue.length = 0
    thumbnailQueued.clear()
  }
})

watch(currentPage, () => {
  if (thumbnailOpen.value) void nextTick(scrollActiveThumbnailIntoView)
  void nextTick(updateCurrentTocPosition)
})

watch(tocOpen, open => {
  if (open) void nextTick(updateCurrentTocPosition)
})

/** href 格式: "页码|页内纵向偏移(pt, 左上原点)" */
function buildOutline() {
  if (!pdm) return
  const map = (nodes: import('../../services/pdfium').PdmOutline[]): TocItem[] =>
    nodes.map(n => ({
      label: n.title,
      href: n.page != null ? `${n.page + 1}|${n.y != null ? n.y.toFixed(1) : ''}` : undefined,
      subitems: n.children.length ? map(n.children) : null,
    }))
  try {
    tocItems.value = map(pdm.outline())
  } catch (e) {
    console.warn('outline failed:', e)
  }
}

function tocNavigate(href: string) {
  const destination = tocDestinationOf(href)
  if (!destination) return
  pushBack()
  const yOffset = Math.max(0, destination.y * displaySizeOf(destination.page).sy - 60)
  gotoPage(destination.page, false, yOffset)
}

/* ================= 划词: 高亮 / 想法 / 复制 / AI 翻译 ================= */

interface HlRect { x: number; y: number; w: number; h: number }
interface SelInfo {
  text: string
  page: number
  /** 页内坐标 (scale=1, 左上原点), 缩放无关 */
  rects: HlRect[]
  /** 工具条锚点 (视口坐标) */
  anchor: { x: number; y: number }
}

const selection = ref<SelInfo | null>(null)
const annotations = ref<AnnotationRec[]>([])
const activeAnnotation = ref<AnnotationRec | null>(null)
const noteDraft = ref('')

const encodeLoc = (page: number, rects: HlRect[]) =>
  `p:${page}:${JSON.stringify(rects.map(r => [r.x, r.y, r.w, r.h].map(v => +v.toFixed(2))))}`

function decodeLoc(cfi: string): { page: number; rects: HlRect[] } | null {
  const m = /^p:(\d+):(.+)$/.exec(cfi)
  if (!m) return null
  try {
    const arr = JSON.parse(m[2]) as number[][]
    return { page: parseInt(m[1], 10), rects: arr.map(([x, y, w, h]) => ({ x, y, w, h })) }
  } catch {
    return null
  }
}

const highlights = computed(() => annotations.value.filter(a => a.kind !== 'bookmark'))
/** 书摘: 按页排序、复制全部、导出、金句卡片 (composables/useNotesTools 的 PDF 模式) */
const notes = reactive(useNotesTools({
  meta,
  annotations,
  getView: () => null,
  getSmartToc: () => [],
  lang: () => (textLang(settings.language)),
  pdfSource: () => {
    const doc = pdm
    return doc && pdfNoteSource(pageCount.value, i => doc.text(i), (page, model, start, end) => {
      const rects = rangeRects(model, start, end)
      return rects.length ? encodeLoc(page, rects) : ''
    })
  },
  pdfLoc: cfi => {
    const loc = decodeLoc(cfi)
    return loc ? { page: loc.page, y: loc.rects[0]?.y ?? 0 } : null
  },
}))
const sortedHighlights = computed(() => notes.highlightGroups.flatMap(g => g.items))
const cardCover = ref<string>()
watch(() => notes.card, async c => {
  if (c && cardCover.value === undefined) cardCover.value = (meta.value?.hasCover && (await (await getStorage()).getCoverUrl(bookId))) || ''
})

/** 按页索引的高亮矩形 (模板渲染用) */
const pageHls = computed(() => {
  const map = new Map<number, Array<{ a: AnnotationRec; r: HlRect; key: string }>>()
  for (const a of highlights.value) {
    const loc = decodeLoc(a.cfi)
    if (!loc) continue
    const list = map.get(loc.page) ?? []
    loc.rects.forEach((r, i) => list.push({ a, r, key: `${a.id}:${i}` }))
    map.set(loc.page, list)
  }
  return map
})

const hlStyle = (page: number, r: HlRect, color: string) => {
  const display = displaySizeOf(page)
  return {
    left: `${r.x * display.sx}px`,
    top: `${r.y * display.sy}px`,
    width: `${r.w * display.sx}px`,
    height: `${r.h * display.sy}px`,
    background: HIGHLIGHT_COLORS[color] ?? color,
  }
}

/* ---- PDF 全文搜索: PDFium 字符模型 → 命中区间 → 精确几何高亮 ---- */

interface PdfSearchHit {
  page: number
  a: number
  b: number
  rects: HlRect[]
}

const PDF_SEARCH_LIMIT = 2000
const pdfSearchInput = ref<HTMLInputElement>()
const pdfSearchOpen = ref(false)
const pdfSearchQuery = ref('')
const pdfSearchResults = ref<PdfSearchHit[]>([])
const pdfSearchActive = ref(-1)
const pdfSearchRunning = ref(false)
const pdfSearchProgress = ref(0)
const pdfSearchDoneQuery = ref('')
const pdfSearchMatchCase = ref(false)
const pdfSearchWholeWord = ref(false)
let pdfSearchSession = 0
let pdfSearchTimer: ReturnType<typeof setTimeout> | undefined

const pdfSearchStatus = computed(() => {
  if (pdfSearchRunning.value) return `${Math.round(pdfSearchProgress.value * 100)}%`
  if (!pdfSearchDoneQuery.value) return ''
  if (!pdfSearchResults.value.length) return '0 / 0'
  return `${pdfSearchActive.value + 1} / ${pdfSearchResults.value.length}${pdfSearchResults.value.length >= PDF_SEARCH_LIMIT ? '+' : ''}`
})

const pdfSearchRectsByPage = computed(() => {
  const byPage = new Map<number, Array<{ key: string; rect: HlRect; active: boolean }>>()
  if (!pdfSearchOpen.value) return byPage
  pdfSearchResults.value.forEach((hit, hitIndex) => {
    const list = byPage.get(hit.page) ?? []
    hit.rects.forEach((rect, rectIndex) => {
      list.push({ key: `${hitIndex}:${rectIndex}`, rect, active: hitIndex === pdfSearchActive.value })
    })
    byPage.set(hit.page, list)
  })
  return byPage
})

function appendSearchUnits(
  units: string[],
  indexes: number[] | null,
  value: string,
  sourceIndex: number,
) {
  const normalized = pdfSearchMatchCase.value
    ? value.normalize('NFKC')
    : value.normalize('NFKC').toLocaleLowerCase()
  for (const ch of normalized) {
    if (/\s/u.test(ch)) {
      if (units.length && units.at(-1) !== ' ') {
        units.push(' ')
        indexes?.push(sourceIndex)
      }
    } else {
      units.push(ch)
      indexes?.push(sourceIndex)
    }
  }
}

function querySearchUnits(value: string): string[] {
  const units: string[] = []
  appendSearchUnits(units, null, value.trim(), 0)
  if (units.at(-1) === ' ') units.pop()
  return units
}

function modelSearchUnits(model: ReturnType<PdfiumDoc['text']>) {
  const units: string[] = []
  const indexes: number[] = []
  for (let i = 0; i < model.count; i++) {
    const code = model.codes[i]
    if (!code || code === 13) continue
    appendSearchUnits(units, indexes, String.fromCodePoint(code), i)
  }
  return { units, indexes }
}

function pageSearchHits(page: number, needle: string[]): PdfSearchHit[] {
  if (!pdm || !needle.length) return []
  const model = pdm.text(page - 1)
  const { units, indexes } = modelSearchUnits(model)
  const hits: PdfSearchHit[] = []
  const lastStart = units.length - needle.length
  for (let start = 0; start <= lastStart; start++) {
    let matched = true
    for (let j = 0; j < needle.length; j++) {
      if (units[start + j] !== needle[j]) {
        matched = false
        break
      }
    }
    if (!matched) continue
    const a = indexes[start]
    const b = indexes[start + needle.length - 1] + 1
    if (pdfSearchWholeWord.value) {
      const before = a > 0 ? String.fromCodePoint(model.codes[a - 1] ?? 0) : ''
      const after = b < model.count ? String.fromCodePoint(model.codes[b] ?? 0) : ''
      if (isSearchWordChar(before) || isSearchWordChar(after)) continue
    }
    const rects = rangeRects(model, a, b)
    if (rects.length) hits.push({ page, a, b, rects })
    start += Math.max(0, needle.length - 1)
  }
  return hits
}

function isSearchWordChar(value: string) {
  return value ? /[\p{L}\p{N}_]/u.test(value) : false
}

function togglePdfSearchOption(option: 'case' | 'word') {
  if (option === 'case') pdfSearchMatchCase.value = !pdfSearchMatchCase.value
  else pdfSearchWholeWord.value = !pdfSearchWholeWord.value
  schedulePdfSearch()
}

async function activatePdfSearchHit(index: number) {
  const count = pdfSearchResults.value.length
  if (!count) {
    pdfSearchActive.value = -1
    return
  }
  const normalizedIndex = ((index % count) + count) % count
  pdfSearchActive.value = normalizedIndex
  const hit = pdfSearchResults.value[normalizedIndex]
  const firstRect = hit.rects[0]
  if (!firstRect) return

  selection.value = null
  if (pdfLayout.value === 'reflow') await switchPdfLayout('original')

  if (bookPaged.value) {
    await pagedGoto(hit.page)
    await nextTick()
    const box = pagedBox.value
    const holder = holderOf(hit.page)
    if (box && holder) {
      const boxRect = box.getBoundingClientRect()
      const holderRect = holder.getBoundingClientRect()
      const display = displaySizeOf(hit.page)
      box.scrollTo({
        left: Math.max(0, box.scrollLeft + holderRect.left - boxRect.left + (firstRect.x + firstRect.w / 2) * display.sx - box.clientWidth / 2),
        top: Math.max(0, box.scrollTop + holderRect.top - boxRect.top + firstRect.y * display.sy - box.clientHeight * 0.3),
      })
    }
  } else {
    currentPage.value = hit.page
    scrollGoto(
      hit.page,
      false,
      Math.max(0, firstRect.y * displaySizeOf(hit.page).sy - (scroller.value?.clientHeight ?? 0) * 0.3),
    )
    updateViewport()
  }
}

async function runPdfSearch() {
  clearTimeout(pdfSearchTimer)
  const query = pdfSearchQuery.value.trim()
  const needle = querySearchUnits(query)
  const session = ++pdfSearchSession
  pdfSearchResults.value = []
  pdfSearchActive.value = -1
  pdfSearchProgress.value = 0
  pdfSearchDoneQuery.value = ''
  if (!pdm || !needle.length) {
    pdfSearchRunning.value = false
    return
  }

  pdfSearchRunning.value = true
  const hits: PdfSearchHit[] = []
  try {
    for (let page = 1; page <= pageCount.value && hits.length < PDF_SEARCH_LIMIT; page++) {
      if (session !== pdfSearchSession) return
      try {
        const remaining = PDF_SEARCH_LIMIT - hits.length
        hits.push(...pageSearchHits(page, needle).slice(0, remaining))
      } catch (e) {
        console.warn(`PDF search skipped page ${page}`, e)
      }
      pdfSearchProgress.value = page / Math.max(1, pageCount.value)
      if (page % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    if (session !== pdfSearchSession) return
    pdfSearchResults.value = hits
    pdfSearchDoneQuery.value = query
    if (hits.length) {
      const index = hits.findIndex(hit => hit.page >= currentPage.value)
      await activatePdfSearchHit(index >= 0 ? index : 0)
    }
  } finally {
    if (session === pdfSearchSession) pdfSearchRunning.value = false
  }
}

function schedulePdfSearch() {
  clearTimeout(pdfSearchTimer)
  pdfSearchSession++
  if (!pdfSearchQuery.value.trim()) {
    pdfSearchResults.value = []
    pdfSearchActive.value = -1
    pdfSearchDoneQuery.value = ''
    pdfSearchRunning.value = false
    return
  }
  pdfSearchTimer = setTimeout(() => void runPdfSearch(), 180)
}

async function onPdfSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closePdfSearch()
    return
  }
  if (e.key !== 'Enter') return
  e.preventDefault()
  const query = pdfSearchQuery.value.trim()
  if (pdfSearchDoneQuery.value !== query) {
    await runPdfSearch()
  } else {
    await activatePdfSearchHit(pdfSearchActive.value + (e.shiftKey ? -1 : 1))
  }
}

function openPdfSearch() {
  pdfSearchOpen.value = true
  closeDrawer()
  nextTick(() => {
    pdfSearchInput.value?.focus()
    pdfSearchInput.value?.select()
  })
}

function closePdfSearch() {
  clearTimeout(pdfSearchTimer)
  pdfSearchSession++
  pdfSearchOpen.value = false
  pdfSearchRunning.value = false
}

const pdfSearchRectStyle = (page: number, r: HlRect) => {
  const display = displaySizeOf(page)
  return {
    left: `${r.x * display.sx}px`,
    top: `${r.y * display.sy}px`,
    width: `${r.w * display.sx}px`,
    height: `${r.h * display.sy}px`,
  }
}

/* ---- PDFium 几何选择: 引擎字符坐标 → 自算命中/选区/绘制 (原生手感) ---- */

const liveSel = ref<{ page: number; a: number; b: number } | null>(null)
let dragSel: { page: number; anchor: number; moved: boolean } | null = null
let suppressClick = false
let panDrag: {
  viewport: HTMLElement
  x: number
  y: number
  left: number
  top: number
} | null = null
let wheelPageDelta = 0
let wheelPageReset: ReturnType<typeof setTimeout> | undefined
let wheelPageLockedUntil = 0
let wheelLastTs = 0
/** 页内可滚动时, 只有停在边缘后新起的滚动才允许翻页 */
let wheelEdgeArmed = false
let touchGesture: {
  x: number
  y: number
  lastDistance: number
  pinching: boolean
  /** 触摸开始时视口是否已在页首 / 页尾 (翻页模式上下滑动翻页用) */
  atStart: boolean
  atEnd: boolean
} | null = null

const liveRects = computed(() => {
  if (!liveSel.value || !pdm) return null
  const { page, a, b } = liveSel.value
  return { page, rects: rangeRects(pdm.text(page - 1), a, b) }
})
watch(selection, v => {
  if (!v) liveSel.value = null
})

/** 视口坐标 → 某页边界索引; clampToPage 时拖出页面按页首/页尾处理 */
function boundaryAt(page: number, clientX: number, clientY: number, clampToPage = false): number {
  const holder = holderOf(page)
  if (!holder || !pdm) return -1
  const hb = holder.getBoundingClientRect()
  const display = displaySizeOf(page)
  const x = (clientX - hb.left) / display.sx
  const y = (clientY - hb.top) / display.sy
  const model = pdm.text(page - 1)
  if (clampToPage) {
    if (y < 0) return 0
    const dims = dimensionsOf(page)
    if (y > dims.h) return model.count
    const b = hitBoundary(model, Math.min(Math.max(x, 0), dims.w), y)
    return b >= 0 ? b : y < dims.h / 2 ? 0 : model.count
  }
  return hitBoundary(model, x, y)
}

function onScrollerPointerDown(e: PointerEvent) {
  if (!pdm) return
  if (e.button === 1 || e.button === 2) {
    const viewport = e.currentTarget as HTMLElement | null
    if (!viewport) return
    e.preventDefault()
    panDrag = {
      viewport,
      x: e.clientX,
      y: e.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
    }
    viewport.classList.add('is-panning')
    window.addEventListener('pointermove', onPanMove)
    window.addEventListener('pointerup', onPanUp, { once: true })
    return
  }
  if (e.button !== 0) return
  if ((e.target as HTMLElement).closest?.('.p-link')) return
  const holder = (e.target as HTMLElement).closest?.('.p-holder') as HTMLElement | null
  liveSel.value = null
  selection.value = null
  if (!holder) return
  const page = Number(holder.dataset.page)
  const b = boundaryAt(page, e.clientX, e.clientY)
  if (b < 0) return
  dragSel = { page, anchor: b, moved: false }
  // 不用 pointer capture (会把 click/dblclick 兼容事件重定向到捕获元素,
  // 打断双击取词与点击高亮), 拖拽期间挂 window 监听
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragUp, { once: true })
}

function onPanMove(e: PointerEvent) {
  if (!panDrag) return
  e.preventDefault()
  panDrag.viewport.scrollTo({
    left: panDrag.left - (e.clientX - panDrag.x),
    top: panDrag.top - (e.clientY - panDrag.y),
  })
}

function onPanUp() {
  window.removeEventListener('pointermove', onPanMove)
  panDrag?.viewport.classList.remove('is-panning')
  panDrag = null
}

function onPdfWheel(e: WheelEvent) {
  const viewport = e.currentTarget as HTMLElement | null
  if (!viewport) return
  if (e.ctrlKey || (isMacPlatform && e.metaKey)) {
    e.preventDefault()
    zoomStep(e.deltaY < 0 ? 1 : -1)
  } else if (e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
    e.preventDefault()
    viewport.scrollLeft += e.deltaY
  } else if (e.altKey) {
    e.preventDefault()
    viewport.scrollTop += e.deltaY * 4
  } else if (bookPaged.value && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
    const now = performance.now()
    const dir: 1 | -1 = e.deltaY > 0 ? 1 : -1
    if (viewport.scrollHeight - viewport.clientHeight > 1) {
      // 单页上下滑动阅读: 页面高于视口时先交给原生滚动；停在页首/页尾后
      // 重新发起的一段滚动才翻页，避免触控板惯性把整页直接带过去。
      const fresh = now - wheelLastTs > 120
      wheelLastTs = now
      if (!atPagedEdge(viewport, dir)) {
        wheelEdgeArmed = false
        wheelPageDelta = 0
        return
      }
      if (fresh) wheelEdgeArmed = true
      if (!wheelEdgeArmed) return
      e.preventDefault()
      wheelPageDelta += e.deltaY
      if (now >= wheelPageLockedUntil && Math.abs(wheelPageDelta) >= 72) {
        wheelPageLockedUntil = now + 420
        wheelEdgeArmed = false
        wheelPageDelta = 0
        void pagedTurnFromEdge(dir)
      }
      return
    }
    // 整页/书籍视图中把触控板与滚轮的纵向意图转换为一次翻页，避免轻触连跳。
    e.preventDefault()
    clearTimeout(wheelPageReset)
    wheelPageDelta += e.deltaY
    wheelPageReset = setTimeout(() => { wheelPageDelta = 0 }, 180)
    if (now >= wheelPageLockedUntil && Math.abs(wheelPageDelta) >= 72) {
      wheelPageLockedUntil = now + 420
      if (wheelPageDelta > 0) nextPage()
      else prevPage()
      wheelPageDelta = 0
    }
  }
}

/** 翻页模式下视口是否已停在页首 (dir < 0) / 页尾 (dir > 0) */
function atPagedEdge(viewport: HTMLElement, dir: 1 | -1): boolean {
  return dir > 0
    ? viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1
    : viewport.scrollTop <= 0
}

/** 从页面边缘继续滑动时翻页: 往后落到下一页页首，往前落到上一页页尾，保持上下滑动阅读连贯 */
async function pagedTurnFromEdge(dir: 1 | -1) {
  if (!bookPaged.value) return
  if (dir > 0) {
    const next = (pagedPages.value.at(-1) ?? currentPage.value) + 1
    if (next > pageCount.value) return
    await pagedGoto(next)
    return
  }
  const prev = pagedPages.value[0] - 1
  if (prev < 1) return
  await pagedGoto(prev)
  const box = pagedBox.value
  if (box) box.scrollTo({ top: box.scrollHeight - box.clientHeight })
}

function touchDistance(touches: TouchList): number {
  if (touches.length < 2) return 0
  return Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  )
}

function onPdfTouchStart(e: TouchEvent) {
  if (e.touches.length >= 2) {
    touchGesture = {
      x: 0,
      y: 0,
      lastDistance: touchDistance(e.touches),
      pinching: true,
      atStart: false,
      atEnd: false,
    }
    return
  }
  const touch = e.touches[0]
  if (!touch) return
  const viewport = e.currentTarget as HTMLElement | null
  touchGesture = {
    x: touch.clientX,
    y: touch.clientY,
    lastDistance: 0,
    pinching: false,
    atStart: !!viewport && atPagedEdge(viewport, -1),
    atEnd: !!viewport && atPagedEdge(viewport, 1),
  }
}

function onPdfTouchMove(e: TouchEvent) {
  if (!touchGesture || e.touches.length < 2) return
  e.preventDefault()
  const distance = touchDistance(e.touches)
  if (!touchGesture.lastDistance) {
    touchGesture.lastDistance = distance
    return
  }
  const ratio = distance / touchGesture.lastDistance
  if (ratio >= 1.12) {
    zoomStep(1)
    touchGesture.lastDistance = distance
  } else if (ratio <= 0.89) {
    zoomStep(-1)
    touchGesture.lastDistance = distance
  }
}

function onPdfTouchEnd(e: TouchEvent) {
  const gesture = touchGesture
  if (!gesture) return
  if (e.touches.length) {
    if (gesture.pinching && e.touches.length === 1) touchGesture = null
    return
  }
  touchGesture = null
  if (!bookPaged.value || gesture.pinching) return
  const touch = e.changedTouches[0]
  if (!touch) return
  const dx = touch.clientX - gesture.x
  const dy = touch.clientY - gesture.y
  const horizontal = Math.abs(dx) >= 56 && Math.abs(dx) >= Math.abs(dy) * 1.2
  // 上下滑动: 触摸开始时已停在页尾再上滑翻到下一页，停在页首再下滑回上一页；
  // 页内还能滚动时交给原生滚动，不抢手势。
  const vertical = !horizontal && Math.abs(dy) >= 56 && Math.abs(dy) >= Math.abs(dx) * 1.2
  const verticalDir: 1 | -1 | 0 = !vertical ? 0
    : dy < 0 && gesture.atEnd ? 1
    : dy > 0 && gesture.atStart ? -1
    : 0
  if (!horizontal && !verticalDir) return
  liveSel.value = null
  selection.value = null
  dragSel = null
  suppressClick = true
  // 手指滑过时浏览器多半不发 click; 不及时复位会吞掉下一次轻点
  setTimeout(() => { suppressClick = false }, 400)
  tapGate.cancel()
  if (verticalDir) void pagedTurnFromEdge(verticalDir)
  else if (dx < 0) nextPage()
  else prevPage()
}

function onDragMove(e: PointerEvent) {
  if (!pdm || !dragSel) return
  const cur = boundaryAt(dragSel.page, e.clientX, e.clientY, true)
  if (cur < 0) return
  dragSel.moved = true
  const a = Math.min(dragSel.anchor, cur)
  const b = Math.max(dragSel.anchor, cur)
  liveSel.value = b > a ? { page: dragSel.page, a, b } : null
}

function onDragUp() {
  window.removeEventListener('pointermove', onDragMove)
  if (!pdm || !dragSel) return
  const drag = dragSel
  dragSel = null
  const sel = liveSel.value
  if (!drag.moved || !sel || sel.b <= sel.a) {
    liveSel.value = null
    return
  }
  suppressClick = true
  finishPdmSelection(sel.page, sel.a, sel.b)
}

/** 选区落定 → 复用既有划词工具条流程 (高亮/想法/复制/翻译) */
function finishPdmSelection(page: number, a: number, b: number) {
  if (!pdm) return
  const model = pdm.text(page - 1)
  const rects = rangeRects(model, a, b)
  const text = rangeText(model, a, b).replace(/\s+/g, ' ').trim()
  if (!rects.length || !text) {
    liveSel.value = null
    return
  }
  liveSel.value = { page, a, b }
  selection.value = selectionInfo(page, rects, text)
}

function selectionInfo(page: number, rects: HlRect[], text: string): SelInfo {
  const holder = holderOf(page)
  const hb = holder?.getBoundingClientRect()
  const display = displaySizeOf(page)
  const last = rects[rects.length - 1]
  return {
    text,
    page,
    rects,
    anchor: hb
      ? {
          x: Math.min(hb.left + (last.x + last.w) * display.sx, window.innerWidth - 20),
          y: hb.top + (last.y + last.h) * display.sy,
        }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  }
}

function onScrollerDblClick(e: MouseEvent) {
  if (!pdm) return
  // 手机翻页模式的双击归单手翻页 (呼出工具栏), 不选词
  if (oneHandPaged()) return
  const holder = (e.target as HTMLElement).closest?.('.p-holder') as HTMLElement | null
  if (!holder) return
  const page = Number(holder.dataset.page)
  const b = boundaryAt(page, e.clientX, e.clientY)
  if (b < 0) return
  const wr = wordRange(pdm.text(page - 1), b)
  if (wr) finishPdmSelection(page, wr[0], wr[1])
}

const selBarStyle = computed(() => {
  if (!selection.value) return {}
  const { x, y } = selection.value.anchor
  const toolbarWidth = Math.min(isPaper.value && bdSupported ? 560 : 420, window.innerWidth - 24)
  const centerX = window.innerWidth <= toolbarWidth + 24
    ? window.innerWidth / 2
    : Math.min(Math.max(x, toolbarWidth / 2 + 12), window.innerWidth - toolbarWidth / 2 - 12)
  const toolbarHeight = 48
  const below = y + 12
  const top = below + toolbarHeight <= window.innerHeight - 12
    ? below
    : Math.max(12, y - toolbarHeight - 12)
  return {
    left: `${centerX}px`,
    top: `${top}px`,
  }
})

async function addHighlight(color: string, withNote = false) {
  const s = selection.value
  if (!s) return
  const storage = await getStorage()
  const rec: Omit<AnnotationRec, 'id'> = {
    bookId,
    kind: 'highlight',
    cfi: encodeLoc(s.page, s.rects),
    text: s.text.slice(0, HIGHLIGHT_TEXT_MAX),
    color,
    createdAt: Date.now(),
  }
  const id = await storage.addAnnotation(rec)
  const saved = { ...rec, id }
  annotations.value.push(saved)
  window.getSelection()?.removeAllRanges()
  selection.value = null
  if (withNote) {
    noteDraft.value = ''
    activeAnnotation.value = saved
  } else {
    toast(t('reader.highlighted'), 'success')
  }
}

async function saveNote() {
  if (!activeAnnotation.value) return
  const storage = await getStorage()
  const note = noteDraft.value.trim()
  await storage.updateAnnotation(activeAnnotation.value.id, { note })
  const item = annotations.value.find(a => a.id === activeAnnotation.value!.id)
  if (item) item.note = note
  activeAnnotation.value = null
  toast(t('reader.noteSaved'), 'success')
}

async function removeAnnotation(a: AnnotationRec) {
  const storage = await getStorage()
  await storage.deleteAnnotation(a.id)
  annotations.value = annotations.value.filter(x => x.id !== a.id)
  activeAnnotation.value = null
}

function gotoAnnotation(a: AnnotationRec) {
  const loc = decodeLoc(a.cfi)
  if (!loc) return
  pushBack()
  gotoPage(loc.page, false, Math.max(0, (loc.rects[0]?.y ?? 0) * displaySizeOf(loc.page).sy - 100))
}

function liveRectStyle(page: number, r: HlRect) {
  const display = displaySizeOf(page)
  return {
    left: `${r.x * display.sx}px`,
    top: `${r.y * display.sy}px`,
    width: `${r.w * display.sx}px`,
    height: `${r.h * display.sy}px`,
  }
}

/** 点击命中已有高亮 → 打开想法编辑 (高亮矩形不拦截事件, 以免影响划词) */
function onHolderClick(e: MouseEvent, page: number) {
  if (suppressClick) {
    suppressClick = false
    return
  }
  if (window.getSelection()?.toString()) return
  if ((e.target as HTMLElement).closest('.p-link')) return
  const holder = holderOf(page)
  if (!holder) return
  const hb = holder.getBoundingClientRect()
  const display = displaySizeOf(page)
  const px = (e.clientX - hb.left) / display.sx
  const py = (e.clientY - hb.top) / display.sy
  const hit = pageHls.value.get(page)?.find(
    ({ r }) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h,
  )
  if (hit) {
    noteDraft.value = hit.a.note ?? ''
    activeAnnotation.value = hit.a
    return
  }
  if (isPhone.value) {
    phoneTap(e)
    return
  }
  if (bookPaged.value) {
    const ratio = (e.clientX - hb.left) / Math.max(1, hb.width)
    const edge = presentationMode.value ? 0.5 : 0.14
    if (ratio <= edge) prevPage()
    else if (ratio >= 1 - edge) nextPage()
  }
}

async function copySelection() {
  const copiedSelection = selection.value
  if (!copiedSelection?.text) return
  try {
    await navigator.clipboard.writeText(copiedSelection.text)
    toast(t('paper.copied'), 'success')
  } catch {
    toast(t('common.copyFailed'), 'error')
  }
  if (shouldClearCopiedSelection(selection.value, copiedSelection)) selection.value = null
}

/* ---- 划词 AI 翻译 (点击才触发, 流式输出, 可关闭即取消) ---- */

const SEL_PROMPT =
  '你是专业的学术论文翻译。把用户给出的论文片段翻译成流畅准确的简体中文: ' +
  '术语首次出现保留英文原文于括号内, 公式、变量名、引用编号原样保留。只输出译文, 不要任何解释。'

const selTr = ref<{ src: string; out: string; busy: boolean; error: string } | null>(null)
const selTrPos = ref<CardPlacement>({ left: 0, maxHeight: 0 })
const selTrStyle = computed(() => {
  const p = selTrPos.value
  return { left: `${p.left}px`, top: p.top === undefined ? undefined : `${p.top}px`, bottom: p.bottom === undefined ? undefined : `${p.bottom}px`, maxHeight: `${p.maxHeight}px` }
})
let selTrSession = 0
let selTrAbort: AbortController | null = null

/** 选区在视口里的上下边: 浮卡放在它上面或下面, 不挡住选中的文字 */
function selectionBounds(s: SelInfo): { top: number; bottom: number } {
  const hb = holderOf(s.page)?.getBoundingClientRect()
  if (!hb || !s.rects.length) return { top: s.anchor.y, bottom: s.anchor.y }
  const { sy } = displaySizeOf(s.page)
  return {
    top: hb.top + Math.min(...s.rects.map(r => r.y)) * sy,
    bottom: hb.top + Math.max(...s.rects.map(r => r.y + r.h)) * sy,
  }
}

function translateHighlight(annotation: AnnotationRec) {
  const loc = decodeLoc(annotation.cfi)
  if (!loc?.rects.length) return
  activeAnnotation.value = null
  translateSelection(selectionInfo(loc.page, loc.rects, annotation.text))
}

function translateSelection(s: SelInfo) {
  if (!aiReady.value) {
    // 直接打开 AI 设置那一页 (以前停在设置首页, 还要自己找)
    toast(isPaper.value ? t('paper.setupHint') : aiNotReadyText(), 'error', 5000)
    void router.push({ path: '/settings', query: { section: 'ai' } })
    return
  }
  // 卡片按实际宽度与可用高度摆放: 选区在下半屏时放在上面, 不再跑出屏幕
  selTrPos.value = placeSelectionCard({ x: s.anchor.x, ...selectionBounds(s) }, { width: window.innerWidth, height: window.innerHeight }, Math.min(400, window.innerWidth - 32))
  window.getSelection()?.removeAllRanges()
  selection.value = null
  void runSelTr(s.text)
}

/** 划词翻译 / 解读: 流式写进浮卡; 出错时原因留在卡片里, 可以重试 */
async function runSelTr(text: string) {
  selTrAbort?.abort()
  const abort = (selTrAbort = new AbortController())
  selTr.value = { src: text, out: '', busy: true, error: '' }
  const session = ++selTrSession
  try {
    // 论文划词 → 学术翻译; 藏书划词 → AI 解读 (中文书场景)
    const lang = textLang(settings.language)
    const messages: AiMessage[] = isPaper.value
      ? [
          { role: 'system', content: SEL_PROMPT },
          { role: 'user', content: text },
        ]
      : [
          {
            role: 'system',
            content: withInitialPrompt(readerSystemPrompt({ title: meta.value?.title, author: meta.value?.author }, '', settings.language), settings.aiInitialPrompt),
          },
          { role: 'user', content: explainPrompt(text, lang, settings.aiExplainPrompt) },
        ]
    for await (const delta of chatStream(messages, abort.signal)) {
      if (session !== selTrSession) return
      selTr.value.out += delta
    }
  } catch (e: any) {
    if (session === selTrSession && selTr.value && !abort.signal.aborted) selTr.value.error = aiErrorText(e, t)
  } finally {
    if (session === selTrSession && selTr.value) selTr.value.busy = false
  }
}

function retrySelTr() {
  if (selTr.value && !selTr.value.busy) void runSelTr(selTr.value.src)
}

/** 关掉浮卡: 同时停下还在写的翻译 / 解读 (本机模型不再白白占着) */
function closeSelTr() {
  selTrSession++
  selTrAbort?.abort()
  selTrAbort = null
  selTr.value = null
}

async function copySelTr() {
  if (!selTr.value?.out) return
  try {
    // 解读是 Markdown 回答: 复制成纯文本
    await navigator.clipboard.writeText(isPaper.value ? selTr.value.out : chatPlainText(selTr.value.out))
    toast(t('paper.copied'), 'success')
  } catch {
    toast(t('common.copyFailed'), 'error')
  }
}

/* ================= 整页翻译面板: 版式对照连续滚动 (独立于左栏) ================= */

interface MirPageData {
  paras: PaperParagraph[]
  trs: string[]
  err?: string
}

/** 右侧视图: 版式对照 (默认) / 段落列表 */
const VIEW_KEY = 'lightread-paper-view'
const viewMode = ref<'mirror' | 'cards'>(localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'mirror')
const effectiveMode = computed(() => viewMode.value)

/** 每页的段落与译文 (提取/翻译均按需触发, 译文走 localStorage 缓存) */
const mirData = ref<Record<number, MirPageData>>({})
/** 对照视图当前页 (独立于左栏页码) */
const mirCur = ref(1)
/** 正在翻译的页码, 0 为空闲 */
const translatingPage = ref(0)
const expanded = ref<Set<number>>(new Set())
/** 已切回原文的块: "页:块id" */
const showOrig = ref<Set<string>>(new Set())
let translateSession = 0
let mirSettleTimer: ReturnType<typeof setTimeout> | undefined
let mirScrollScheduled = false

const mirScroller = ref<HTMLElement>()
const mirScale = ref(1)
const MIR_PAD = 12
const MIR_GAP = 12
const mirRendered = new Map<number, number>()
const mirRendering = new Set<number>()

const mirHolderW = computed(() => baseDims.value.w * mirScale.value)
const mirHolderH = computed(() => baseDims.value.h * mirScale.value)
const mirHolderStyle = computed(() => ({ width: `${mirHolderW.value}px`, height: `${mirHolderH.value}px` }))

const curMir = computed(() => mirData.value[mirCur.value])

const origText = (p: PaperParagraph) => restorePlaceholders(p.text, p.placeholders)
const trText = (d: MirPageData, id: number) => restorePlaceholders(d.trs[id] ?? '', d.paras[id]?.placeholders)

/**
 * 版式求解 (先算好每个块的最终几何再填充, 避免遮罩互相覆盖):
 * 按列分组 → 列内按纵向排序 → 与下一块重叠时裁掉本块底部。按 (段落数组, 缩放) 缓存。
 */
interface BlockRect {
  left: number
  top: number
  width: number
  height: number
  base: number
}
const layoutCache = new WeakMap<PaperParagraph[], { scale: number; map: Map<number, BlockRect> }>()

function solveLayout(paras: PaperParagraph[], s: number): Map<number, BlockRect> {
  const hit = layoutCache.get(paras)
  if (hit && Math.abs(hit.scale - s) < 1e-4) return hit.map
  const pageH = baseDims.value.h
  const pageW = baseDims.value.w * s
  const rects = paras
    .filter(p => p.bbox)
    .map(p => ({
      id: p.id,
      left: p.bbox!.x * s,
      top: (pageH - p.bbox!.y - p.bbox!.h) * s,
      width: p.bbox!.w * s,
      height: p.bbox!.h * s,
      base: Math.max(8, Math.min(26, (p.fontSize ?? 10) * s)),
    }))
  const groups: Record<string, typeof rects> = { L: [], R: [], full: [] }
  for (const r of rects) {
    const key = r.width > pageW * 0.6 ? 'full' : r.left + r.width / 2 < pageW / 2 ? 'L' : 'R'
    groups[key].push(r)
  }
  for (const key of ['L', 'R', 'full']) {
    const arr = groups[key].sort((a, b) => a.top - b.top)
    for (let i = 0; i < arr.length - 1; i++) {
      const cur = arr[i]
      const next = arr[i + 1]
      if (cur.top + cur.height > next.top - 2) cur.height = Math.max(10, next.top - 2 - cur.top)
    }
  }
  const map = new Map(rects.map(r => [r.id, r]))
  layoutCache.set(paras, { scale: s, map })
  return map
}

/** 按容量预计算字号: 中文按 1 字宽、拉丁按 0.52 估算, 使文本恰好放进框 */
function fitFont(text: string, w: number, h: number, base: number) {
  let eff = 0
  for (const ch of text) eff += ch.charCodeAt(0) > 0x2e00 ? 1 : 0.52
  eff = Math.max(eff, 1)
  let f = Math.min(base, Math.sqrt((w * h) / (1.36 * eff)))
  for (let i = 0; i < 10; i++) {
    const cap = Math.max(1, Math.floor(w / f)) * Math.max(1, Math.floor(h / (f * 1.34)))
    if (cap >= eff * 1.04) break
    f *= 0.95
  }
  return Math.max(7, f)
}

interface MirBlock {
  id: number
  text: string
  orig: boolean
  style: Record<string, string>
}

/** 某页已译几何段落 → 定位好的对照块 */
function blocksOf(n: number): MirBlock[] {
  const d = mirData.value[n]
  if (!d || !d.trs.some(Boolean)) return []
  const map = solveLayout(d.paras, mirScale.value)
  const out: MirBlock[] = []
  for (const p of d.paras) {
    if (!p.bbox) continue
    const tr = trText(d, p.id)
    if (!tr) continue
    const r = map.get(p.id)
    if (!r) continue
    const orig = showOrig.value.has(`${n}:${p.id}`)
    const text = orig ? origText(p) : tr
    out.push({
      id: p.id,
      text,
      orig,
      style: {
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
        fontSize: `${fitFont(text, r.width, r.height, r.base)}px`,
      },
    })
  }
  return out
}

/** 兜底微调: 预计算字号后仍溢出的个别块 (换行低效) 再小步递减 */
let fitQueued = false
function queueFit() {
  if (fitQueued) return
  fitQueued = true
  nextTick(() =>
    requestAnimationFrame(() => {
      fitQueued = false
      const host = mirScroller.value
      if (!host) return
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('.pm-block'))) {
        let size = parseFloat(el.style.fontSize || '12')
        let guard = 6
        while (guard-- > 0 && size > 7 && el.scrollHeight > el.clientHeight + 2) {
          size *= 0.95
          el.style.fontSize = `${size}px`
        }
      }
    }),
  )
}
watch([mirData, showOrig], queueFit)

function setMode(mode: 'mirror' | 'cards') {
  viewMode.value = mode
  localStorage.setItem(VIEW_KEY, mode)
  if (mode === 'mirror') nextTick(() => mirLayoutNow())
}

function toggleBlock(n: number, id: number) {
  // 划词选择时不触发切换
  if (window.getSelection()?.toString()) return
  const key = `${n}:${id}`
  const next = new Set(showOrig.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  showOrig.value = next
}

/** 段落提取 (按页缓存), 顺带装入已缓存的译文 */
async function ensureParas(page: number): Promise<MirPageData> {
  const cur = mirData.value[page]
  if (cur) return cur
  const d: MirPageData = { paras: [], trs: [] }
  try {
    // 段落几何提取: PDFium 字符流合成 runs → 既有聚类管线
    const dims = dimensionsOf(page)
    const items = pdm ? textRuns(pdm.text(page - 1), dims.h) : []
    d.paras = extractParagraphsFromItems(items, dims.w)
    // 严格算法无结果时宽松兜底: 只要页面有文字就切得出块
    if (!d.paras.length) d.paras = extractParagraphsLooseFromItems(items)
  } catch (e: any) {
    console.error('paragraph extraction failed:', e)
    d.err = String(e?.message ?? e).slice(0, 160)
  }
  d.trs = new Array(d.paras.length).fill('')
  const cached = cachedTranslation(bookId, page, d.paras.length)
  if (cached) d.trs = cached
  mirData.value = { ...mirData.value, [page]: d }
  return d
}

/* ================= PDF 流式阅读：文本层重排为单栏正文 ================= */

interface ReflowParagraph {
  id: number
  text: string
  fontSize: number
}

interface ReflowPage {
  page: number
  paras: ReflowParagraph[]
}

const reflowScroller = ref<HTMLElement>()
const reflowPages = ref<ReflowPage[]>([])
const reflowBuilding = ref(false)
const reflowBuilt = ref(false)
const reflowProcessed = ref(0)
const reflowError = ref('')
const reflowBodyFont = ref(10)
const typographyOpen = ref(false)
let reflowBuildPromise: Promise<void> | null = null
let reflowSession = 0
let reflowScrollScheduled = false

const reflowStyle = computed<Record<string, string>>(() => {
  const colors = resolveReaderColors(settings.reader.theme, resolvedTheme.value === 'dark')
  return {
    '--reflow-bg': colors.bg,
    '--reflow-fg': colors.fg,
    '--reflow-link': colors.link,
    '--reflow-font-size': `${settings.readerPrefs.fontSize}px`,
    '--reflow-line-height': String(settings.readerPrefs.lineHeight),
    '--reflow-font-family': readerFontChoice(settings.reader.fontFamily, settings.customFonts).family || 'inherit',
    '--reflow-align': settings.reader.justify ? 'justify' : 'start',
    '--reflow-side-pad': `${Math.max(2, settings.reader.gap)}%`,
  }
})

function isReflowHeading(p: ReflowParagraph): boolean {
  return p.text.length <= 180 && p.fontSize >= reflowBodyFont.value * 1.28
}

async function ensureReflowFont() {
  const choice = readerFontChoice(settings.reader.fontFamily, settings.customFonts)
  if (choice.kind === 'font') await injectFontIntoDoc(document, choice.font)
}

watch(
  () => [pdfLayout.value, settings.reader.fontFamily, settings.customFonts.length] as const,
  ([layout]) => {
    if (layout === 'reflow') void ensureReflowFont()
  },
)

async function buildReflow() {
  const session = ++reflowSession
  reflowBuilding.value = true
  reflowError.value = ''
  reflowProcessed.value = 0
  const pages: ReflowPage[] = []
  const sizes: number[] = []
  try {
    for (let page = 1; page <= pageCount.value; page++) {
      const data = await ensureParas(page)
      if (session !== reflowSession) return
      const paras = data.paras
        .map(p => ({
          id: p.id,
          text: origText(p),
          fontSize: p.fontSize ?? 10,
        }))
        .filter(p => p.text.trim())
      if (paras.length) {
        pages.push({ page, paras })
        sizes.push(...paras.map(p => p.fontSize).filter(Boolean))
      }
      reflowProcessed.value = page
      if (page % 4 === 0) {
        reflowPages.value = [...pages]
        await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
    }
    sizes.sort((a, b) => a - b)
    reflowBodyFont.value = sizes[Math.floor(sizes.length / 2)] || 10
    reflowPages.value = pages
    reflowBuilt.value = true
    await ensureReflowFont()
  } catch (e: any) {
    console.error('reflow extraction failed:', e)
    reflowError.value = String(e?.message ?? e).slice(0, 200)
  } finally {
    if (session === reflowSession) reflowBuilding.value = false
  }
}

function ensureReflow(): Promise<void> {
  if (reflowBuilt.value) return Promise.resolve()
  if (!reflowBuildPromise) {
    reflowBuildPromise = buildReflow().finally(() => {
      reflowBuildPromise = null
    })
  }
  return reflowBuildPromise
}

function reflowPageAtCenter(): number {
  const el = reflowScroller.value
  if (!el) return currentPage.value
  const anchor = el.scrollTop + el.clientHeight * 0.32
  let page = reflowPages.value[0]?.page ?? currentPage.value
  for (const section of Array.from(el.querySelectorAll<HTMLElement>('[data-reflow-page]'))) {
    if (section.offsetTop > anchor) break
    page = Number(section.dataset.reflowPage) || page
  }
  return page
}

function onReflowScroll() {
  if (reflowScrollScheduled) return
  reflowScrollScheduled = true
  requestAnimationFrame(() => {
    reflowScrollScheduled = false
    const page = reflowPageAtCenter()
    if (page !== currentPage.value) currentPage.value = page
  })
}

function reflowGoto(n: number, smooth = false) {
  const el = reflowScroller.value
  if (!el || !reflowPages.value.length) return
  const clamped = Math.min(Math.max(1, n || 1), pageCount.value)
  const target = reflowPages.value.find(p => p.page >= clamped) ?? reflowPages.value.at(-1)
  if (!target) return
  const section = el.querySelector<HTMLElement>(`[data-reflow-page="${target.page}"]`)
  if (!section) return
  el.scrollTo({ top: Math.max(0, section.offsetTop - 24), behavior: smooth ? 'smooth' : 'auto' })
  currentPage.value = target.page
}

function reflowStep(direction: -1 | 1) {
  const pages = reflowPages.value
  if (!pages.length) return
  let index = pages.findIndex(p => p.page >= currentPage.value)
  if (index < 0) index = pages.length - 1
  const target = pages[Math.min(Math.max(0, index + direction), pages.length - 1)]
  reflowGoto(target.page, true)
}

async function switchPdfLayout(next: 'original' | 'reflow') {
  if (pdfLayout.value === next) return
  const targetPage = currentPage.value
  stopAutoRead()
  selection.value = null
  closeSelTr()
  zoomMenu.value = false
  shortcutsOpen.value = false
  typographyOpen.value = false
  backStack.value = []
  forwardStack.value = []
  settings.pdf.layout = next
  renderedScale.clear()
  await nextTick()
  if (next === 'reflow') {
    void ensureReflow().then(() => {
      if (pdfLayout.value === 'reflow') nextTick(() => reflowGoto(targetPage))
    })
    reflowGoto(targetPage)
  } else if (bookPaged.value) {
    await pagedGoto(targetPage)
  } else {
    attachScrollListener()
    scrollGoto(targetPage)
    updateViewport()
  }
  observeActiveViewport()
}

async function openOriginalPage(page: number) {
  currentPage.value = page
  await switchPdfLayout('original')
}

/* ---- 对照视图: 连续滚动 (虚拟化渲染 + 停稳翻译) ---- */

function mirHolderOf(n: number) {
  return mirScroller.value?.querySelector<HTMLElement>(`[data-mp="${n}"]`) ?? null
}

async function renderMirPage(n: number) {
  if (!pdm || n < 1 || n > pageCount.value || mirRendering.has(n)) return
  const holder = mirHolderOf(n)
  if (!holder) return
  const s = mirScale.value
  if (mirRendered.get(n) === s) return
  mirRendering.add(n)
  try {
    const canvas = await renderBitmapCanvas(n, s)
    if (s !== mirScale.value) return
    holder.querySelector('.mp-canvas')?.replaceChildren(canvas)
    mirRendered.set(n, s)
  } finally {
    mirRendering.delete(n)
  }
}

function mirEvict(center: number) {
  const { keep } = renderWindow(center, mirScale.value)
  for (const n of [...mirRendered.keys()]) {
    if (Math.abs(n - center) > keep) {
      mirHolderOf(n)?.querySelector('.mp-canvas')?.replaceChildren()
      mirRendered.delete(n)
    }
  }
}

function mirPageAtCenter(): number {
  const el = mirScroller.value
  if (!el || !mirHolderH.value) return 1
  const center = el.scrollTop + el.clientHeight / 2 - MIR_PAD
  const idx = Math.floor(center / (mirHolderH.value + MIR_GAP))
  return Math.min(Math.max(idx + 1, 1), pageCount.value)
}

function updateMirViewport() {
  const cur = mirPageAtCenter()
  if (cur !== mirCur.value) mirCur.value = cur
  for (let i = cur - 1; i <= cur + 2; i++) renderMirPage(i)
  mirEvict(cur)
}

function onMirScroll() {
  if (mirScrollScheduled) return
  mirScrollScheduled = true
  requestAnimationFrame(() => {
    mirScrollScheduled = false
    updateMirViewport()
  })
}

watch(mirCur, () => {
  expanded.value = new Set()
  clearTimeout(mirSettleTimer)
  mirSettleTimer = setTimeout(mirSettled, 600)
})

/** 对照视图滚动停稳: 提取当前页段落并翻译 (缓存优先; 面板打开即视为翻译授权) */
async function mirSettled() {
  if (!translateOpen.value) return
  const p = mirCur.value
  await ensureParas(p)
  queueFit()
  if (aiReady.value) runTranslateFor(p)
}

function mirGoto(n: number) {
  const clamped = Math.min(Math.max(1, n || 1), pageCount.value)
  mirScroller.value?.scrollTo({ top: Math.max(0, MIR_PAD + (clamped - 1) * (mirHolderH.value + MIR_GAP)) })
}

/** 重算对照缩放 (适宽), 保持当前页锚点 */
function mirLayoutNow() {
  const el = mirScroller.value
  if (!el) return
  const next = Math.min(Math.max((el.clientWidth - 40) / baseDims.value.w, 0.2), 2.5)
  const anchor = mirCur.value
  if (Math.abs(next - mirScale.value) > 1e-4) {
    mirScale.value = next
    mirRendered.clear()
  }
  nextTick(() => {
    mirGoto(anchor)
    updateMirViewport()
    queueFit()
  })
}

/** 右栏: 翻译 / 原生 Agent, 点击才展开, 打开论文默认纯 PDF 阅读 */
const rightTab = ref<'translate' | 'agent' | null>(null)
const translateOpen = computed(() => rightTab.value === 'translate')

/* ---- 分栏拖拽: 右栏宽度可调, 持久化 ---- */
const RIGHTW_KEY = 'lightread-paper-rightw'
const rightW = ref(parseFloat(localStorage.getItem(RIGHTW_KEY) ?? '') || 0)
const rightPaneStyle = computed(() =>
  rightW.value > 0 ? { flex: `0 0 ${rightW.value}px` } : { flex: '0 0 42%' },
)

function startSplit(e: PointerEvent) {
  const split = e.currentTarget as HTMLElement
  const container = split.parentElement!
  split.setPointerCapture(e.pointerId)
  const move = (ev: PointerEvent) => {
    const rect = container.getBoundingClientRect()
    rightW.value = Math.min(Math.max(rect.right - ev.clientX, 300), rect.width * 0.75)
  }
  const up = () => {
    split.removeEventListener('pointermove', move)
    split.removeEventListener('pointerup', up)
    localStorage.setItem(RIGHTW_KEY, String(Math.round(rightW.value)))
  }
  split.addEventListener('pointermove', move)
  split.addEventListener('pointerup', up)
}

async function openRight(tab: 'translate' | 'agent') {
  if (rightTab.value === tab) return closeRight()
  const wasOpen = rightTab.value !== null
  cancelTranslate()
  rightTab.value = tab
  await nextTick()
  if (!wasOpen) {
    // 面板挂载后左栏变窄, 重排原文页
    await relayout(true)
    if (rightPane.value) resizeObserver?.observe(rightPane.value)
  }
  if (tab === 'translate') {
    // 对照视图: 独立连续滚动, 打开时跳到左栏当前页
    mirScroller.value?.addEventListener('scroll', onMirScroll, { passive: true })
    if (mirScroller.value) resizeObserver?.observe(mirScroller.value)
    mirCur.value = currentPage.value
    mirLayoutNow()
    nextTick(() => {
      mirGoto(currentPage.value)
      updateMirViewport()
      mirSettled()
    })
  }
}

function closeRight() {
  cancelTranslate()
  rightTab.value = null
  nextTick(() => void relayout(true))
}

function cancelTranslate() {
  translateSession++
  translatingPage.value = 0
}

/** 翻译某页 (缓存/已译则跳过; force 重译) */
async function runTranslateFor(page: number, force = false) {
  const d = await ensureParas(page)
  if (!d.paras.length) return
  if (!force && d.trs.some(Boolean)) return
  if (!aiReady.value) return
  const session = ++translateSession
  translatingPage.value = page
  try {
    await translatePage(
      bookId,
      page,
      d.paras.map(p => p.text),
      snapshot => {
        if (session === translateSession) {
          mirData.value = { ...mirData.value, [page]: { ...d, trs: snapshot } }
        }
      },
      () => session !== translateSession,
    )
  } catch (e: any) {
    if (session === translateSession) {
      toast(`${t('paper.translateFailed')}: ${e?.message ?? e}`, 'error', 6000)
    }
  } finally {
    if (session === translateSession) translatingPage.value = 0
  }
}

function toggleOriginal(id: number) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

/* ---- BabelDOC 整本重排版翻译 ---- */
type BdPhase = 'checking' | 'notfound' | 'ready'
type BdContextSource = 'abstract' | 'selection' | 'saved' | 'manual'
const BD_CONTEXT_SOURCE_LABELS: Record<BdContextSource, string> = {
  abstract: 'paper.bdSourceAbstract',
  selection: 'paper.bdSourceSelection',
  saved: 'paper.bdSourceSaved',
  manual: 'paper.bdSourceManual',
}
const bdSupported = babeldocSupported()
const bd = ref<{
  open: boolean
  phase: BdPhase
  status?: BabeldocStatus
  pages: string
  targetLanguage: BabeldocTargetLanguageCode
}>({
  open: false,
  phase: 'checking',
  pages: '',
  targetLanguage: loadBabeldocTargetLanguage(),
})
const bdContext = ref({
  source: '',
  sourceKind: 'manual' as BdContextSource,
  english: '',
  translation: '',
  generatedFrom: '',
  busy: false,
  error: '',
  approved: false,
})
const bdProviderOk = computed(() => babeldocUsableProvider())
const bdContextReady = computed(() =>
  !isPaper.value || Boolean(bdContext.value.english.trim() && bdContext.value.translation.trim()),
)
const bdTargetLanguage = computed(() => resolveBabeldocTargetLanguage(bd.value.targetLanguage))
let bdAbstractCache: string | undefined
let bdContextGeneration = 0
let bdContextAbort: AbortController | null = null

function invalidateBdContextGeneration() {
  bdContextGeneration++
  bdContextAbort?.abort()
  bdContextAbort = null
  bdContext.value.busy = false
}

function abstractForBabeldoc(): string {
  if (bdAbstractCache !== undefined) return bdAbstractCache
  if (!pdm) return ''
  const texts: string[] = []
  for (let page = 0; page < Math.min(3, pageCount.value); page++) {
    try {
      texts.push(pdm.pageText(page))
    } catch { /* 个别页提取失败时继续尝试后续首页 */ }
  }
  bdAbstractCache = extractAbstractCandidate(texts)
  return bdAbstractCache
}

const bdContextSourceLabel = computed(() => t(BD_CONTEXT_SOURCE_LABELS[bdContext.value.sourceKind]))

function setBdContextSource(source: string, sourceKind: BdContextSource) {
  invalidateBdContextGeneration()
  bdContext.value = {
    source: source.slice(0, PAPER_CONTEXT_SOURCE_CHAR_LIMIT),
    sourceKind,
    english: '',
    translation: '',
    generatedFrom: '',
    busy: false,
    error: '',
    approved: false,
  }
}

function applySavedBdContext(saved: ApprovedPaperTranslationContext) {
  invalidateBdContextGeneration()
  bdContext.value = {
    source: saved.source,
    sourceKind: 'saved',
    english: saved.english,
    translation: saved.translation,
    generatedFrom: saved.source,
    busy: false,
    error: '',
    approved: true,
  }
}

function initializeBdContext(seed?: { text: string; kind: BdContextSource }) {
  if (!isPaper.value) return
  if (seed?.text.trim()) {
    setBdContextSource(seed.text.trim(), seed.kind)
    return
  }
  const saved = loadPaperTranslationContext(bookId, bd.value.targetLanguage)
  if (saved) {
    applySavedBdContext(saved)
    return
  }
  useAbstractForBdContext()
}

async function checkBabeldoc() {
  bd.value.phase = 'checking'
  const st = await babeldocStatus().catch(() => ({ found: false, path: '', version: '' }))
  bd.value.status = st
  bd.value.phase = st.found ? 'ready' : 'notfound'
}

async function showBabeldoc(seed?: { text: string; kind: BdContextSource }) {
  if (babeldocTaskActive()) {
    toast(t('paper.bdAlreadyRunning'))
    return
  }
  bd.value = {
    open: true,
    phase: 'checking',
    pages: '',
    targetLanguage: loadBabeldocTargetLanguage(),
  }
  const status = checkBabeldoc()
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  initializeBdContext(seed)
  await status
}

function openBabeldoc() {
  void showBabeldoc()
}

function closeBabeldoc() {
  invalidateBdContextGeneration()
  bd.value.open = false
}

function useAbstractForBdContext() {
  const abstract = abstractForBabeldoc()
  setBdContextSource(abstract, 'abstract')
  if (!abstract) bdContext.value.error = t('paper.bdAbstractNotFound')
}

function onBdTargetLanguageChange() {
  bd.value.targetLanguage = saveBabeldocTargetLanguage(bd.value.targetLanguage)
  if (!isPaper.value) return
  const source = bdContext.value.source.trim()
  const sourceKind = bdContext.value.sourceKind
  const saved = loadPaperTranslationContext(bookId, bd.value.targetLanguage)
  if (saved) {
    applySavedBdContext(saved)
    return
  }
  if (!source) {
    useAbstractForBdContext()
    return
  }
  setBdContextSource(source, sourceKind === 'saved' ? 'manual' : sourceKind)
}

function onBdContextSourceInput() {
  invalidateBdContextGeneration()
  if (bdContext.value.source !== bdContext.value.generatedFrom) {
    bdContext.value.english = ''
    bdContext.value.translation = ''
  }
  bdContext.value.sourceKind = 'manual'
  bdContext.value.error = ''
  bdContext.value.approved = false
}

function markBdContextDirty() {
  invalidateBdContextGeneration()
  bdContext.value.approved = false
}

async function generateBdContext() {
  if (!meta.value || !bdContext.value.source.trim() || bdContext.value.busy) return
  if (!aiReady.value) {
    toast(t('paper.setupHint'), 'error', 5000)
    return
  }
  const source = bdContext.value.source
  const session = ++bdContextGeneration
  const controller = new AbortController()
  bdContextAbort = controller
  bdContext.value.busy = true
  bdContext.value.error = ''
  try {
    const generated = await generatePaperTranslationContext(
      meta.value.title,
      source,
      bd.value.targetLanguage,
      () => session !== bdContextGeneration || source !== bdContext.value.source,
      controller.signal,
    )
    if (session !== bdContextGeneration || source !== bdContext.value.source) return
    bdContext.value.english = generated.english
    bdContext.value.translation = generated.translation
    bdContext.value.generatedFrom = source
    bdContext.value.approved = false
  } catch (error: any) {
    if (session === bdContextGeneration) {
      bdContext.value.error = String(error?.message ?? error).slice(0, 240)
    }
  } finally {
    if (session === bdContextGeneration) {
      if (bdContextAbort === controller) bdContextAbort = null
      bdContext.value.busy = false
    }
  }
}

function useSelectionAsBdContext() {
  const selected = selection.value?.text.trim()
  if (!selected) return
  window.getSelection()?.removeAllRanges()
  selection.value = null
  void showBabeldoc({ text: selected, kind: 'selection' })
}

function startBabeldoc() {
  if (!meta.value) return
  let backgroundPrompt: string | undefined
  if (isPaper.value) {
    if (!bdContextReady.value) return
    const previousContext = loadPaperTranslationContext(bookId, bd.value.targetLanguage)
    let approved
    try {
      approved = savePaperTranslationContext(bookId, {
        source: bdContext.value.source,
        english: bdContext.value.english,
        translation: bdContext.value.translation,
        targetLanguage: bd.value.targetLanguage,
      })
    } catch {
      toast(t('paper.bdContextSaveFailed'), 'error', 6000)
      return
    }
    if (
      bd.value.targetLanguage === 'zh'
      && approved.updatedAt !== previousContext?.updatedAt
    ) {
      cancelTranslate()
      const untranslated: Record<number, MirPageData> = {}
      for (const [page, data] of Object.entries(mirData.value)) {
        untranslated[Number(page)] = {
          ...data,
          trs: new Array(data.paras.length).fill(''),
        }
      }
      mirData.value = untranslated
    }
    backgroundPrompt = buildBabeldocContextPrompt(approved)
    bdContext.value.approved = true
  }
  const started = startBabeldocTask({
    bookId,
    fileName: meta.value.fileName,
    title: meta.value.title,
    kind: isPaper.value ? 'paper' : 'book',
    targetLanguage: bd.value.targetLanguage,
    pages: bd.value.pages,
    backgroundPrompt,
  })
  if (started) closeBabeldoc()
}

function copyInstall() {
  navigator.clipboard?.writeText(INSTALL_CMD)
    .then(() => toast(t('paper.bdCopied')), () => toast(t('common.copyFailed'), 'error'))
}

/* ================= 读书功能集 (藏书 PDF): 听书 / 自动翻页 ================= */

/** 页文本 (听书 / AI 上下文) */
async function pageTextFor(n: number): Promise<string> {
  return pdm ? pdfSpeechText(pdm.pageText(n - 1)) : ''
}

/** Agent 快照使用零基页索引，并保留页内换行供全文结构化阅读。 */
function agentPageText(pageIndex: number): string {
  return pdm ? pdm.pagePlainText(pageIndex).trim() : ''
}

/* ---- 自动阅读：翻页模式按页前进，滚动模式连续下移 ---- */
const autoReading = ref(false)
const autoPanel = ref(false)
let autoPageTimer: ReturnType<typeof setInterval> | undefined
let autoScrollFrame: number | undefined
const autoClock = new AutoScrollClock()
const autoPosition = new ScrollAccumulator()
let autoPanelTimer: ReturnType<typeof setTimeout> | undefined

function cancelAutoPanelCollapse() {
  clearTimeout(autoPanelTimer)
  autoPanelTimer = undefined
}

/** 自动阅读运行时，控制条短暂展示反馈后收起到顶部状态按钮。 */
function scheduleAutoPanelCollapse(delay = 1800) {
  cancelAutoPanelCollapse()
  if (!autoReading.value || !autoPanel.value) return
  autoPanelTimer = setTimeout(() => {
    autoPanel.value = false
    autoPanelTimer = undefined
  }, delay)
}

function collapseAutoPanel() {
  cancelAutoPanelCollapse()
  autoPanel.value = false
}

function toggleAutoPanel() {
  if (autoPanel.value) {
    collapseAutoPanel()
    return
  }
  autoPanel.value = true
  ttsPanel.value = false
  if (autoReading.value) scheduleAutoPanelCollapse(4000)
}

function stepAutoScroll(now: number) {
  if (!autoReading.value || bookPaged.value) return
  const el = pdfLayout.value === 'reflow' ? reflowScroller.value : scroller.value
  if (!el) {
    stopAutoRead()
    return
  }

  const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
  if (el.scrollTop >= maxTop - 1) {
    el.scrollTop = maxTop
    stopAutoRead()
    return
  }

  // “秒/页”在连续模式中换算为每秒滚动一个页面高度的速度。
  const stepHeight = pdfLayout.value === 'reflow' ? el.clientHeight : holderH.value
  if (document.hidden) {
    autoClock.reset()
    autoPosition.reset()
  } else {
    const dy = autoClock.step(now, stepHeight / Math.max(3, settings.autoReadSeconds))
    if (dy) autoPosition.move(el, dy)
  }
  autoScrollFrame = requestAnimationFrame(stepAutoScroll)
}

function startAutoRead() {
  stopAutoRead()
  autoReading.value = true
  if (bookPaged.value) {
    autoPageTimer = setInterval(() => {
      if (atLastPage.value) {
        stopAutoRead()
        return
      }
      nextPage()
    }, settings.autoReadSeconds * 1000)
  } else {
    autoClock.reset()
    autoPosition.reset()
    autoScrollFrame = requestAnimationFrame(stepAutoScroll)
  }
  scheduleAutoPanelCollapse()
}

function stopAutoRead() {
  autoReading.value = false
  clearInterval(autoPageTimer)
  autoPageTimer = undefined
  if (autoScrollFrame != null) cancelAnimationFrame(autoScrollFrame)
  autoScrollFrame = undefined
  autoClock.reset()
  autoPosition.reset()
  cancelAutoPanelCollapse()
}

watch(() => settings.autoReadSeconds, () => {
  if (autoReading.value && bookPaged.value) startAutoRead()
})

/* ---- 听书 (Edge 在线 / 本地离线 / 系统语音) ---- */
const ttsPanel = ref(false)
const ttsState = ref<'stopped' | 'playing' | 'paused'>('stopped')
const { sleepMode, sleepAt, sleepPause, setSleep } = useSleepTimer(ttsState, () => {
  if (ttsState.value !== 'playing') return
  pauseTTS()
  toast(t('tts.sleepDone'))
})
const countdown = useListenCountdown(sleepAt, sleepPause)
useListenKeepAlive(ttsState, () => meta.value?.title ?? '')
/** 音色选择面板 (VoicePickerSheet) 与入口行上的「音色名 · 来源」 */
const voiceSheet = ref(false)
const voiceSummary = useVoiceSummary()
const unavailableVoice = computed(() => (settings.ttsEngine === 'system' || !edgeAvailable()) && !systemSpeechAvailable()
  ? t('tts.systemUnsupported') : '')
watch(ttsState, state => {
  setListenMediaKeyHandler(state === 'stopped' ? null : key => {
    if (key === 'stop') stopTTS()
    else if (key === 'play' || key === 'pause') {
      if (ttsState.value === 'paused') resumeTTS()
      else if (key === 'pause') pauseTTS()
    } else {
      const page = spokenPage.value + (key === 'next' ? 1 : -1)
      if (page < 1 || page > pageCount.value) return
      const paused = ttsState.value === 'paused'
      gotoPage(page)
      void startTTS(page)
      if (paused) pauseTTS()
    }
  })
}, { flush: 'sync' })
onBeforeUnmount(() => setListenMediaKeyHandler(null))
let ttsSession = 0
const readerVisible = computed(() => route.path === '/read-paper/' + bookId)
const reconnecting = ref(false)
const spokenPage = ref(1)
useListeningSession(ttsState, {
  title: () => meta.value?.title ?? '',
  detail: () => ttsState.value === 'paused' ? t('tts.paused') : reconnecting.value ? t('tts.reconnecting')
    : t('library.paperPages', { current: spokenPage.value, total: pageCount.value }),
  toggle: () => ttsState.value === 'paused' ? resumeTTS() : pauseTTS(),
  stop: stopTTS,
})
watch(readerVisible, visible => {
  if (!visible) {
    ttsPanel.value = false
    if (isFullscreen.value) void setFullscreen(false)
  } else if (ttsState.value !== 'stopped') {
    gotoPage(spokenPage.value)
    ttsPanel.value = true
  }
}, { flush: 'post' })

/** 长文本按标点切块, 避免超长 utterance 在部分引擎上卡死 */
function splitChunks(text: string, max = 400): string[] {
  const chunks: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = -1
    for (const re of [/[。！？.!?][^。！？.!?]*$/, /[；;，,][^；;，,]*$/, /\s\S*$/]) {
      const m = rest.slice(0, max).match(re)
      if (m && m.index != null && m.index > max * 0.3) {
        cut = m.index + 1
        break
      }
    }
    if (cut <= 0) cut = max
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) chunks.push(rest)
  return chunks
}

const waitWhilePaused = async () => {
  while (ttsState.value === 'paused') await sleep(200)
}
/** await 期间状态可能被外部修改, 用函数取值绕开 TS 控制流收窄 */
const ttsStopped = () => ttsState.value === 'stopped'

async function openTTSPanel() {
  ttsPanel.value = !ttsPanel.value
  if (ttsPanel.value) autoPanel.value = false
}

async function startTTS(page = currentPage.value) {
  if (unavailableVoice.value) {
    toast(unavailableVoice.value, 'error')
    return
  }
  const session = ++ttsSession
  reconnecting.value = false
  spokenPage.value = page
  stopSpeech()
  resetEdgeFailure()
  stopAutoRead()
  ttsState.value = 'playing'
  try {
    let pageNum = page
    let spokeAnything = false
    while (session === ttsSession && !ttsStopped() && pageNum <= pageCount.value) {
      const text = await pageTextFor(pageNum)
      if (text) {
        spokeAnything = true
        const chunks = splitChunks(text)
        let nextPageChunks: string[] | undefined
        for (let ci = 0; ci < chunks.length; ci++) {
          await waitWhilePaused()
          if (session !== ttsSession || ttsStopped()) return
          // 预取深度 2 块, 页末接上下一页开头, 翻页时不再等合成
          const upcoming = chunks.slice(ci + 1, ci + 3)
          if (upcoming.length < 2 && pageNum < pageCount.value) {
            nextPageChunks ??= splitChunks(await pageTextFor(pageNum + 1))
            if (session !== ttsSession || ttsStopped()) return
            upcoming.push(...nextPageChunks.slice(0, 2 - upcoming.length))
          }
          await waitWhilePaused()
          if (session !== ttsSession || ttsStopped()) return
          spokenPage.value = pageNum
          const speaking = speakText(chunks[ci], waiting => {
            if (session === ttsSession) reconnecting.value = waiting
          })
          upcoming.forEach((next, i) => prefetchSpeech(next, i + 1))
          if (await speaking === 'cancelled') {
            if (session === ttsSession) stopTTS()
            return
          }
          pingReadingAuto()
        }
      }
      if (session !== ttsSession || ttsStopped()) return
      pageNum++
      if (pageNum > pageCount.value) break
      gotoPage(pageNum)
      await sleep(300)
    }
    if (!spokeAnything && session === ttsSession) {
      toast(t('tts.pdfNoText'), 'error', 4000)
    }
  } catch (e) {
    console.error(e)
    toast(t(listenErrorKey(e)), 'error')
  }
  if (session === ttsSession) ttsState.value = 'stopped'
}

function pauseTTS() {
  ttsState.value = 'paused'
  pauseSpeech()
}

function resumeTTS() {
  ttsState.value = 'playing'
  resumeSpeech()
}

function stopTTS() {
  ttsSession++
  reconnecting.value = false
  ttsState.value = 'stopped'
  stopSpeech()
}

/* ================= 生命周期 ================= */

function originalViewport(): HTMLElement | undefined {
  return bookPaged.value ? pagedBox.value : scroller.value
}

function scrollViewportBy(dx: number, dy: number): boolean {
  const viewport = pdfLayout.value === 'reflow' ? reflowScroller.value : originalViewport()
  if (!viewport) return false
  const left = viewport.scrollLeft
  const top = viewport.scrollTop
  viewport.scrollBy({ left: dx, top: dy })
  return Math.abs(viewport.scrollLeft - left) > 0.5 || Math.abs(viewport.scrollTop - top) > 0.5
}

function scrollByScreen(dir: 1 | -1) {
  const viewport = pdfLayout.value === 'reflow' ? reflowScroller.value : originalViewport()
  if (!viewport) return
  const moved = scrollViewportBy(0, dir * Math.max(80, viewport.clientHeight * 0.88))
  if (bookPaged.value && !moved) void pagedTurnFromEdge(dir)
}

function cycleFitMode() {
  void applyZoom(zoom.value === 'fit-page' ? 'fit-width' : 'fit-page')
}

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [role="textbox"]')) return true
  return target instanceof HTMLElement && target.isContentEditable
}

function focusPageInput() {
  const input = paperRoot.value?.querySelector<HTMLInputElement>('.page-input')
  input?.focus()
  input?.select()
}

function runPdfShortcutCommand(command: PdfReaderShortcutCommandId) {
  switch (command) {
    case 'copy':
      void copySelection()
      break
    case 'print':
      void printDocument()
      break
    case 'saveAs':
      void saveDocumentAs()
      break
    case 'open':
      choosePdfToOpen()
      break
    case 'search':
      openPdfSearch()
      break
    case 'findNext':
    case 'findPrevious':
      if (!pdfSearchOpen.value) openPdfSearch()
      if (pdfSearchResults.value.length) {
        void activatePdfSearchHit(pdfSearchActive.value + (command === 'findPrevious' ? -1 : 1))
      }
      break
    case 'historyBack':
      goBack()
      break
    case 'historyForward':
      goForward()
      break
    case 'zoomIn':
      changeReaderZoom(1)
      break
    case 'zoomOut':
      changeReaderZoom(-1)
      break
    case 'zoomReset':
      resetReaderZoom()
      break
    case 'actualSize':
      void applyZoom(1)
      break
    case 'fitWidth':
      void applyZoom('fit-width')
      break
    case 'layoutSingle':
    case 'layoutFacing':
    case 'layoutBook': {
      const next = command === 'layoutSingle' ? 'single' : command === 'layoutFacing' ? 'facing' : 'book'
      void (async () => {
        if (pdfLayout.value === 'reflow') await switchPdfLayout('original')
        if (mode.value !== 'paged') await switchMode('paged')
        await setSpreadMode(next)
      })()
      break
    }
    case 'focusPage':
      focusPageInput()
      break
    case 'screenUp':
      scrollByScreen(-1)
      break
    case 'screenDown':
      scrollByScreen(1)
      break
    case 'closePanels':
      closeTopPdfPanel()
      break
    case 'toggleHelp':
      toggleShortcutGuide()
      break
    case 'toggleFullscreen':
      void toggleFullscreen()
      break
    case 'presentation':
      void enterPresentation()
      break
    case 'toggleToc':
      toggleDrawerTab('toc')
      break
    case 'cycleFit':
      cycleFitMode()
      break
    case 'togglePageMode':
      void switchMode(mode.value === 'paged' ? 'scroll' : 'paged')
      break
    case 'firstPage':
      gotoPage(1)
      break
    case 'lastPage':
      gotoPage(pageCount.value)
      break
    case 'nextPage':
      nextPage()
      break
    case 'previousPage':
      prevPage()
      break
    case 'pageUp':
      scrollByScreen(-1)
      break
    case 'pageDown':
      scrollByScreen(1)
      break
    case 'lineUp': {
      const moved = scrollViewportBy(0, -48)
      if (bookPaged.value && !moved) void pagedTurnFromEdge(-1)
      break
    }
    case 'lineDown': {
      const moved = scrollViewportBy(0, 48)
      if (bookPaged.value && !moved) void pagedTurnFromEdge(1)
      break
    }
    case 'lineLeft': {
      const moved = scrollViewportBy(-64, 0)
      if (bookPaged.value && !moved) prevPage()
      break
    }
    case 'lineRight': {
      const moved = scrollViewportBy(64, 0)
      if (bookPaged.value && !moved) nextPage()
      break
    }
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (!readerVisible.value) return
  dispatchPdfReaderShortcut(e, isMacPlatform, {
    state: {
      isPaper: isPaper.value,
      pdfLayout: pdfLayout.value,
    },
    isEditableTarget: () => isEditableShortcutTarget(e.target),
    canHandleCommand: command => command !== 'copy'
      || Boolean(selection.value?.text) && !window.getSelection()?.toString(),
    runCommand: runPdfShortcutCommand,
  })
}

function resetAutoScrollClock() { autoClock.reset() }

// Close only the foremost PDF surface; Android Back must not leave the document.
function closeTopPdfPanel() {
  if (document.querySelector('[data-app-modal]')) return
  if (moreMenu.value) moreMenu.value = false
  else if (shortcutsOpen.value) shortcutsOpen.value = false
  else if (typographyOpen.value) typographyOpen.value = false
  else if (zoomMenu.value) zoomMenu.value = false
  else if (selTr.value) closeSelTr()
  else if (selection.value) { selection.value = null; liveSel.value = null; dragSel = null }
  else if (ttsPanel.value) { ttsPanel.value = false; stopTTS() }
  else if (autoPanel.value) { autoPanel.value = false; stopAutoRead() }
  else if (pdfSearchOpen.value) closePdfSearch()
  else if (drawerOpen.value) closeDrawer()
  else if (rightTab.value) closeRight()
  else if (presentationMode.value) void exitPresentation()
  else if (isFullscreen.value) void setFullscreen(false)
}
const pdfSurfaceOpen = computed(() => readerVisible.value && !!(moreMenu.value || shortcutsOpen.value || typographyOpen.value
  || zoomMenu.value || selTr.value || selection.value || ttsPanel.value || autoPanel.value
  || drawerOpen.value || pdfSearchOpen.value || rightTab.value || presentationMode.value || isFullscreen.value))
watch(pdfSurfaceOpen, (open, _previous, cleanup) => {
  if (!open || !isTauri() || !/Android/i.test(navigator.userAgent)) return
  let disposed = false
  let unregister: (() => void) | undefined
  cleanup(() => { disposed = true; unregister?.() })
  void import('@tauri-apps/api/app').then(async ({ onBackButtonPress }) => {
    if (disposed) return
    const listener = await onBackButtonPress(closeTopPdfPanel)
    if (disposed) await listener.unregister()
    else unregister = () => { void listener.unregister() }
  }).catch(error => console.warn('PDF Back listener unavailable', error))
})

onMounted(async () => {
  document.addEventListener('visibilitychange', resetAutoScrollClock)
  // 匿名使用统计: 今天打开过书 (每天一次, 设置 → 隐私 可关闭)
  void pingUsage(true)
  window.addEventListener('keydown', handleKeydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange as EventListener)
  if (isTauri()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      const currentWindow = getCurrentWindow()
      isFullscreen.value = await currentWindow.isFullscreen()
      fullscreenWindowUnlisten = await currentWindow.onResized(async () => {
        const active = await currentWindow.isFullscreen()
        const wasFullscreen = isFullscreen.value
        isFullscreen.value = active
        if (wasFullscreen && !active && presentationMode.value) void exitPresentation(false)
      })
    } catch { /* 浏览器环境或窗口权限不支持时忽略 */ }
  }
  try {
    const storage = await getStorage()
    meta.value = await storage.getBook(bookId)
    if (!meta.value) {
      error.value = t('reader.bookNotFound')
      return
    }
    // 打开方式: 用户选过电子书、或已判定为文字版的书直接转去电子书形态 (services/pdfReflow/viewMode.ts)
    const openView = pdfOpenView(meta.value, settings.pdfReflowDefault)
    if (openView === 'reflow') {
      void router.replace(`/read/${bookId}`)
      return
    }
    const storedAnnotations = await storage.listAnnotations(bookId)
    annotations.value = storedAnnotations.filter(a => decodeLoc(a.cfi))
    // 几百 MB 的 PDF: 不把整本读进 WebView, 不做类型判定, 只用 PDFium 一个引擎 (services/pdfSource.ts)
    const large = await largeStoredPdf(storage, meta.value)
    let fileData: ArrayBuffer | null = null
    if (large) {
      sourcePdfSize.value = large.size
      mupdfRenderFailed = true
    } else {
      const blob = await storage.getBookFile(bookId)
      sourcePdfBlob = blob.slice(0, blob.size, 'application/pdf')
      sourcePdfSize.value = blob.size
      fileData = await blob.arrayBuffer()
    }
    if (fileData && !openView && !pdfKind.value) {
      // 第一次打开: 抽样判定文字版 / 扫描版 (只看文本层, 几页而已), 文字版默认用电子书形态
      try {
        if (defaultPdfView(meta.value, settings.pdfReflowDefault, await detectKind(sourcePdfBlob!)) === 'reflow') {
          void router.replace(`/read/${bookId}`)
          return
        }
      } catch (e) {
        console.warn('[pdf-reflow] detect', e)
      }
    }
    sourcePdfVersion.value = new TextDecoder('latin1')
      .decode(large ? await large.read(0, 16) : fileData!.slice(0, 16))
      .match(/%PDF-(\d\.\d)/)?.[1] ?? ''
    // 流式阅读已下线；读取旧设置时也必须回到原版 PDF。
    settings.pdf.layout = 'original'
    const opened = await pdfPassword.open(large ?? fileData!)
    pdm = opened.doc
    renderPassword = opened.password
    // PDFium 已把字节拷进自己的 wasm 堆; 这份缓冲直接转移给渲染 Worker (MuPDF 在那边再拷进它的堆),
    // 主线程不再留第二份。Worker 起不来时缓冲没被转移, 留给主线程的 MuPDF。此后不要再读 fileData。
    renderBytes = null
    pageRenderer?.close()
    pageRenderer = null
    if (fileData && settings.pdf.renderer === 'mupdf') {
      pageRenderer = PdfRenderClient.create(fileData, renderPassword)
      if (!pageRenderer) renderBytes = new Uint8Array(fileData)
    }
    pageCount.value = pdm.pages.length
    pageDims.value = pdm.pages.map(page => ({ w: page.w, h: page.h }))
    baseDims.value = pageDims.value[0] ?? { w: 612, h: 792 }
    const saved = parseInt(meta.value.location ?? '1', 10)
    currentPage.value = Number.isFinite(saved)
      ? Math.min(Math.max(saved, 1), pageCount.value)
      : 1
    loading.value = false
    await nextTick()
    if (pdfLayout.value === 'reflow') {
      const targetPage = currentPage.value
      void ensureReflow().then(() => {
        if (pdfLayout.value === 'reflow') nextTick(() => reflowGoto(targetPage))
      })
    } else if (bookPaged.value) {
      currentPage.value = spreadOf(currentPage.value)[0]
      await nextTick()
      await renderPaged()
    } else {
      curScale.value = typeof zoom.value === 'number' ? fixedZoomScale(zoom.value) : fitScale(zoom.value)
      attachScrollListener()
      await nextTick()
      // 从电子书形态切回来时带着页内位置 (段落所在高度)
      const fromY = Number(route.query.pdfY)
      const yOffset = Number.isFinite(fromY) && fromY > 0
        ? Math.max(0, fromY * (pageDims.value[currentPage.value - 1]?.h ?? 0) * curScale.value - 24)
        : 0
      if (currentPage.value > 1 || yOffset) scrollGoto(currentPage.value, false, yOffset)
      updateViewport()
    }
    markLaidOut()
    buildOutline()
    resizeObserver = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (pdfLayout.value === 'original') {
          if (bookPaged.value) void renderPaged()
          else if (typeof zoom.value !== 'number') void relayout()
          else if (renderedScale.get(currentPage.value) !== renderKeyFor(currentPage.value, curScale.value)) {
            renderedScale.clear()
            updateViewport()
          }
        }
        if (translateOpen.value) mirLayoutNow()
      }, 200)
    })
    observeActiveViewport()
  } catch (e: any) {
    console.error(e)
    pdfEngineCrashed.value = e instanceof PdfEngineError || isWasmCrash(e)
    if (e instanceof PdfTooLargeError) {
      pdfEngineCrashed.value = false
      error.value = t('reader.pdfTooLarge', { size: formatBytes(e.size) })
    } else error.value = pdfEngineCrashed.value ? t('reader.pdfEngineCrashed') : e?.message ?? t('reader.cantOpenPdf')
  } finally {
    loading.value = false
  }
})

// 安卓音量键翻页 (设置在 EPUB 阅读器的排版面板里, 两边共用): 听书播放时照常调音量
const volumeKeysActive = computed(() => readerVisible.value && settings.volumeKeyTurn && !loading.value && !error.value && ttsState.value !== 'playing')
watch(volumeKeysActive, on => setVolumeKeyHandler(on ? key => (key === 'prev' ? prevPage() : nextPage()) : null), { immediate: true })

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', resetAutoScrollClock)
  setVolumeKeyHandler(null)
  readerAlive = false
  reflowSession++
  invalidateBdContextGeneration()
  window.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.removeEventListener('webkitfullscreenchange', onFullscreenChange as EventListener)
  fullscreenWindowUnlisten?.()
  fullscreenWindowUnlisten = undefined
  translateSession++
  closeSelTr()
  stopTTS()
  stopAutoRead()
  clearTimeout(mirSettleTimer)
  resizeObserver?.disconnect()
  listenedScroller?.removeEventListener('scroll', onScroll)
  listenedScroller = undefined
  clearTimeout(saveTimer)
  clearTimeout(settleTimer)
  clearTimeout(resizeTimer)
  clearTimeout(wheelPageReset)
  clearTimeout(pdfSearchTimer)
  pdfSearchSession++
  thumbnailObserver?.disconnect()
  thumbnailObserver = null
  thumbnailQueue.length = 0
  thumbnailQueued.clear()
  thumbnailRendered.clear()
  thumbnailLastUsed.clear()
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointermove', onPanMove)
  panDrag?.viewport.classList.remove('is-panning')
  panDrag = null
  pdm?.close()
  pdm = null
  mupdfDocPromise?.then(doc => doc?.destroy?.()).catch(() => {})
  mupdfDocPromise = null
  pageRenderer?.close()
  pageRenderer = null
  renderBytes = null
  sourcePdfBlob = null
})
/* ================= 手机阅读界面 (≤720px) =================
 * 与重排书阅读器 (ReaderView) 同一套手机交互: 正文占满全屏, 轻点中间呼出 / 收起顶栏与底栏;
 * 翻页模式下竖屏轻点上 / 下三分之一翻页 (横屏左 / 右). 底栏是页码进度条 + 目录 / 缩略图 / 笔记 /
 * 听书 / 显示五个入口, 面板都是底部抽屉. 桌面工具栏不变. */
const isPhone = useMediaQuery(MQ.phone)
const phoneBars = ref(true)
const displaySheet = ref(false)
const phoneMore = ref(false)
const phoneJump = ref(false)
const phoneJumpInput = ref<HTMLInputElement>()
/** 拖动进度条时的预览页 (松手才跳) */
const slidePage = ref<number | null>(null)
let phoneBarsTimer: ReturnType<typeof setTimeout> | undefined

/** 底部抽屉 (遮罩可点收起) */
const phoneSheetOpen = computed(() => isPhone.value && (drawerOpen.value || displaySheet.value || ttsPanel.value))
/** 打开着任何浮层时工具栏不自动隐去 */
const phoneOverlayOpen = () =>
  phoneSheetOpen.value || phoneMore.value || phoneJump.value || pdfSearchOpen.value || autoPanel.value
  || !!rightTab.value || !!activeAnnotation.value || propertiesOpen.value

watch(phoneOverlayOpen, open => { if (open) hideOneHandTip() })

function showPhoneBars(autoHide = false) {
  phoneBars.value = true
  clearTimeout(phoneBarsTimer)
  if (autoHide) {
    phoneBarsTimer = setTimeout(() => {
      if (!phoneOverlayOpen()) phoneBars.value = false
    }, 3000)
  }
}

function hidePhoneBars() {
  clearTimeout(phoneBarsTimer)
  if (!phoneOverlayOpen()) phoneBars.value = false
}

/** 即使沉浸式顶栏已收起，也保留一个明确的 PDF 菜单入口。 */
function showPhoneMenu() {
  showPhoneBars()
  phoneMore.value = true
}

function closePhoneSheets() {
  closeDrawer()
  displaySheet.value = false
  ttsPanel.value = false
}

/** 底栏入口: 同一时间只开一个抽屉, 再点一次收起 */
function phoneDock(tab: DrawerTab | 'tts' | 'display') {
  const wasOpen = tab === 'tts' ? ttsPanel.value
    : tab === 'display' ? displaySheet.value
    : tab === 'toc' ? tocOpen.value : tab === 'thumbnails' ? thumbnailOpen.value : annoOpen.value
  phoneMore.value = false
  phoneJump.value = false
  if (tab !== 'tts') ttsPanel.value = false
  if (tab !== 'display') displaySheet.value = false
  if (tab === 'tts' || tab === 'display') closeDrawer()
  if (wasOpen) {
    closePhoneSheets()
    return
  }
  if (tab === 'tts') void openTTSPanel()
  else if (tab === 'display') {
    autoPanel.value = false
    displaySheet.value = true
  } else setDrawerTab(tab)
}

/** 轻点正文: 选字 / 划线由各自逻辑处理, 这里只管翻页区与呼出工具栏 */
function phoneTap(e: MouseEvent) {
  if (selection.value || liveSel.value || window.getSelection()?.toString()) return
  const box = (pdfLayout.value === 'reflow' ? reflowScroller.value : bookPaged.value ? pagedBox.value : scroller.value)
    ?.getBoundingClientRect()
  // 单手翻页 (翻页模式): 单击下一页 (工具栏开着时只收起), 双击呼出 / 收起工具栏
  if (box && oneHandPaged() && !autoReading.value) {
    showOneHandTip()
    tapGate.tap(e.clientX, e.clientY, Date.now(), () => {
      if (phoneBars.value) hidePhoneBars()
      else {
        nextPage()
        hidePhoneBars()
      }
    }, () => (phoneBars.value ? hidePhoneBars() : showPhoneBars()))
    return
  }
  // 滚动模式整屏都用来滑动阅读, 轻点只呼出 / 收起工具栏
  const zone = box && bookPaged.value
    ? tapZone({
        x: e.clientX - box.left,
        y: e.clientY - box.top,
        width: box.width,
        height: box.height,
        portrait: box.height > box.width,
        autoReading: autoReading.value,
      })
    : 'menu'
  if (zone === 'prev') {
    prevPage()
    hidePhoneBars()
  } else if (zone === 'next') {
    nextPage()
    hidePhoneBars()
  } else if (phoneBars.value) hidePhoneBars()
  else showPhoneBars()
}

/** 手机翻页模式开着单手翻页 (滚动 / 重排模式轻点仍只管工具栏) */
function oneHandPaged() {
  return isPhone.value && settings.oneHandTurn && bookPaged.value && pdfLayout.value !== 'reflow'
}
const tapGate = createDoubleTap()
onBeforeUnmount(() => tapGate.cancel())

/** 页面以外的留白 (页间灰底 / 流式正文): 页内的轻点由 onHolderClick 处理后转过来 */
function onViewportClick(e: MouseEvent) {
  if (!isPhone.value) return
  const target = e.target as HTMLElement
  if (target.closest('.p-holder, button, a, input')) return
  if (suppressClick) {
    suppressClick = false
    return
  }
  phoneTap(e)
}

/** 目录条目 (含子级) 按页码排好, 进度条拖动时显示落点所在章节 */
const tocMarks = computed(() => {
  const marks: { page: number; label: string }[] = []
  const walk = (items: TocItem[]) => {
    for (const item of items) {
      const page = item.href ? tocDestinationOf(item.href)?.page : undefined
      if (page) marks.push({ page, label: item.label })
      if (item.subitems?.length) walk(item.subitems)
    }
  }
  walk(tocItems.value)
  return marks.sort((a, b) => a.page - b.page)
})

function tocLabelAt(page: number) {
  let label = ''
  for (const mark of tocMarks.value) {
    if (mark.page > page) break
    label = mark.label
  }
  return label
}

const phonePage = computed(() => slidePage.value ?? currentPage.value)

function onPhoneSlideInput(e: Event) {
  slidePage.value = Number((e.target as HTMLInputElement).value)
  showPhoneBars()
}

function onPhoneSlideChange(e: Event) {
  const page = Number((e.target as HTMLInputElement).value)
  slidePage.value = null
  if (Number.isFinite(page) && page !== currentPage.value) gotoPage(page)
  showPhoneBars(true)
}

async function togglePhoneJump() {
  phoneJump.value = !phoneJump.value
  phoneMore.value = false
  if (!phoneJump.value) return
  pageInput.value = String(currentPage.value)
  await nextTick()
  phoneJumpInput.value?.select()
}

function confirmPhoneJump() {
  jumpTo()
  phoneJump.value = false
  showPhoneBars(true)
}

function phoneSearch() {
  phoneMore.value = false
  closePhoneSheets()
  if (pdfSearchOpen.value) closePdfSearch()
  else openPdfSearch()
}

function phoneMoreAction(action: () => unknown) {
  phoneMore.value = false
  void action()
}

function phoneAutoRead() {
  displaySheet.value = false
  toggleAutoPanel()
}

/** 当前缩放的人话: 适高 / 适宽 / 百分比 */
const zoomLabel = computed(() => zoom.value === 'fit-page' ? t('reader.fitHeight')
  : zoom.value === 'fit-width' ? t('reader.fitWidth')
  : zoomPercentLabel(zoom.value as number))

// 开书后先显示工具栏, 几秒无操作收起; 进入手机布局 (旋转 / 分屏) 同样处理
watch([loading, isPhone], ([isLoading, phone]) => {
  if (!isLoading && phone) showPhoneBars(true)
})
// 浮层全部关闭后恢复自动收起
watch(phoneOverlayOpen, open => {
  if (!open && isPhone.value && phoneBars.value) showPhoneBars(true)
})
onBeforeUnmount(() => clearTimeout(phoneBarsTimer))
</script>

<template>
  <div
    ref="paperRoot"
    class="paper"
    :class="{ 'is-fullscreen': isFullscreen, 'is-presentation': presentationMode, 'is-phone': isPhone, 'phone-bars': isPhone && phoneBars }"
  >
    <input
      ref="pdfOpenInput"
      data-reader-pdf-open
      type="file"
      accept=".pdf,application/pdf"
      hidden
      @change="onPdfOpenPicked"
    />
    <header class="paper-header" :class="{ 'phone-hidden': isPhone && !phoneBars }">
      <div class="paper-bar">
        <div class="paper-document">
          <button class="icon-btn document-back" :title="backLabel" @click="router.push(backTarget)">
            <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M14.7 5.3a1 1 0 0 1 0 1.4L9.42 12l5.3 5.3a1 1 0 0 1-1.42 1.4l-6-6a1 1 0 0 1 0-1.4l6-6a1 1 0 0 1 1.42 0z"/></svg>
          </button>
          <div class="paper-title">
            <strong>{{ meta?.title }}</strong>
            <span>{{ t('reader.documentMeta', { total: pageCount, current: currentPage }) }}</span>
          </div>
        </div>

        <!-- 手机顶栏: 搜索 / AI / 更多; 翻译、另存为等收进「更多」 -->
        <div v-if="isPhone" class="phone-top-actions">
          <button
            class="icon-btn pdf-view-switch"
            :title="ebookSwitchable ? t('reader.pdfToEbookTitle') : t('reader.pdfScanNoEbook')"
            :aria-label="t('reader.pdfToEbook')"
            :disabled="!pageCount || !ebookSwitchable || checkingScan"
            @click="switchToEbook"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM13 4h5.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H13M15.5 8h2M15.5 12h2M15.5 16h2"/></svg>
          </button>
          <button
            class="icon-btn"
            :class="{ 'icon-active': pdfSearchOpen }"
            :title="t('reader.searchInBook')"
            :aria-label="t('reader.searchInBook')"
            :aria-pressed="pdfSearchOpen"
            @click="phoneSearch"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M10.5 3a7.5 7.5 0 1 0 4.55 13.46l3.75 3.75a1 1 0 0 0 1.4-1.42l-3.74-3.74A7.5 7.5 0 0 0 10.5 3zM5 10.5a5.5 5.5 0 1 1 11 0 5.5 5.5 0 0 1-11 0z"/></svg>
          </button>
          <button
            v-if="paperAgentRuntimeAvailable()"
            class="icon-btn"
            :class="{ 'icon-active': rightTab === 'agent' }"
            :title="t('paper.agentTitle')"
            :aria-label="t('paper.agentTitle')"
            :disabled="!pageCount"
            @click="closePhoneSheets(); openRight('agent')"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2.5a1 1 0 0 1 .95.69l1.4 4.3a3 3 0 0 0 1.92 1.92l4.3 1.4a1 1 0 0 1 0 1.9l-4.3 1.4a3 3 0 0 0-1.92 1.92l-1.4 4.3a1 1 0 0 1-1.9 0l-1.4-4.3a3 3 0 0 0-1.92-1.92l-4.3-1.4a1 1 0 0 1 0-1.9l4.3-1.4a3 3 0 0 0 1.92-1.92l1.4-4.3A1 1 0 0 1 12 2.5z"/></svg>
          </button>
          <div class="reader-more-wrap">
            <button
              class="icon-btn"
              :class="{ 'icon-active': phoneMore }"
              :title="t('reader.moreActions')"
              :aria-label="t('reader.moreActions')"
              :aria-expanded="phoneMore"
              @click="phoneMore = !phoneMore; phoneJump = false"
            >
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M6 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>
            </button>
            <div v-if="phoneMore" class="reader-more-backdrop" @click="phoneMore = false" />
            <div v-if="phoneMore" class="reader-more-menu card" role="menu">
              <button v-if="isPaper" role="menuitem" :disabled="!pageCount" @click="phoneMoreAction(() => openRight('translate'))">{{ t('paper.openTranslate') }}</button>
              <button v-if="isPaper && bdSupported" role="menuitem" @click="phoneMoreAction(openBabeldoc)">{{ t('paper.bdButton') }}</button>
              <button role="menuitem" @click="phoneMoreAction(saveDocumentAs)">{{ t('reader.saveAs') }}</button>
              <button role="menuitem" @click="phoneMoreAction(openProperties)">{{ t('reader.properties') }}</button>
              <button
                role="menuitemcheckbox"
                class="more-check"
                :aria-checked="settings.reader.portraitScroll"
                :title="t('reader.portraitScrollTitle')"
                @click="phoneMoreAction(() => { settings.reader.portraitScroll = !settings.reader.portraitScroll })"
              >
                <span>{{ t('reader.portraitScrollMenu') }}</span>
                <svg v-if="settings.reader.portraitScroll" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </div>
          </div>
        </div>

        <div v-else class="paper-context-actions">
          <button
            class="btn btn-sm context-action pdf-view-switch"
            :title="ebookSwitchable ? t('reader.pdfToEbookTitle') : t('reader.pdfScanNoEbook')"
            :disabled="!pageCount || !ebookSwitchable || checkingScan"
            @click="switchToEbook"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM13 4h5.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H13M15.5 8h2M15.5 12h2M15.5 16h2"/></svg>
            <span>{{ t('reader.pdfToEbook') }}</span>
          </button>
          <template v-if="isPaper">
            <button
              class="btn btn-sm context-action"
              :class="translateOpen ? 'btn-active' : 'btn-primary'"
              :disabled="!pageCount"
              @click="openRight('translate')"
            >
              {{ t('paper.openTranslate') }}
            </button>
            <button v-if="paperAgentRuntimeAvailable()" class="btn btn-sm context-action" :class="{ 'btn-active': rightTab === 'agent' }" :disabled="!pageCount" @click="openRight('agent')">
              {{ t('paper.agentTitle') }}
            </button>
            <button v-if="bdSupported" class="btn btn-sm context-action" :title="t('paper.bdTooltip')" @click="openBabeldoc">
              {{ t('paper.bdButton') }}
            </button>
          </template>
          <button
            v-else-if="paperAgentRuntimeAvailable()"
            class="btn btn-sm context-action ai-entry"
            :class="{ 'btn-active': rightTab === 'agent' }"
            :disabled="!pageCount"
            @click="openRight('agent')"
          >
            ✦ {{ t('paper.agentTitle') }}
          </button>
          <button class="btn btn-sm change-document" @click="router.push(backTarget)">
            {{ t('reader.changeDocument') }}
          </button>
        </div>
      </div>

      <div v-if="!isPhone" class="pdf-toolbar paper-actions">
        <div class="toolbar-group">
          <button
            class="icon-btn"
            :class="{ 'icon-active': tocOpen }"
            :title="t('reader.toc')"
            :aria-pressed="tocOpen"
            @click="toggleDrawerTab('toc')"
          >
            <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M4 6a1 1 0 0 1 1-1h14a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm0 6a1 1 0 0 1 1-1h14a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm1 5a1 1 0 1 0 0 2h9a1 1 0 1 0 0-2H5z"/></svg>
          </button>
          <button
            class="icon-btn"
            :class="{ 'icon-active': thumbnailOpen }"
            :title="t('reader.thumbnails')"
            :aria-pressed="thumbnailOpen"
            @click="toggleDrawerTab('thumbnails')"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path fill="currentColor" d="M4.75 3.5h5.5c.69 0 1.25.56 1.25 1.25v6.5c0 .69-.56 1.25-1.25 1.25h-5.5c-.69 0-1.25-.56-1.25-1.25v-6.5c0-.69.56-1.25 1.25-1.25zm0 10h5.5c.69 0 1.25.56 1.25 1.25v4.5c0 .69-.56 1.25-1.25 1.25h-5.5c-.69 0-1.25-.56-1.25-1.25v-4.5c0-.69.56-1.25 1.25-1.25zm9-10h5.5c.69 0 1.25.56 1.25 1.25v4.5c0 .69-.56 1.25-1.25 1.25h-5.5c-.69 0-1.25-.56-1.25-1.25v-4.5c0-.69.56-1.25 1.25-1.25zm0 8h5.5c.69 0 1.25.56 1.25 1.25v6.5c0 .69-.56 1.25-1.25 1.25h-5.5c-.69 0-1.25-.56-1.25-1.25v-6.5c0-.69.56-1.25 1.25-1.25z"/>
            </svg>
          </button>
          <button
            class="icon-btn"
            :class="{ 'icon-active': annoOpen }"
            :title="t('reader.highlightsTab')"
            :aria-pressed="annoOpen"
            @click="toggleDrawerTab('annotations')"
          >
            <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M15.6 3.6a2 2 0 0 1 2.8 0l2 2a2 2 0 0 1 0 2.8l-9.2 9.2a2 2 0 0 1-.9.5l-4 1a1 1 0 0 1-1.2-1.2l1-4a2 2 0 0 1 .5-.9l9-9.4zM14 7.4 7 14.6l-.5 2 2-.5 7-7.2L14 7.4zm2.4-2.4-1 1L17 7.6l1-1-1.6-1.6z"/></svg>
          </button>
        </div>
        <span class="toolbar-sep" />

        <div class="toolbar-group toolbar-page">
          <button class="icon-btn" :title="t('reader.prevPage')" :disabled="atFirstPage" @click="prevPage">
            <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M14.7 5.3a1 1 0 0 1 0 1.4L9.42 12l5.3 5.3a1 1 0 0 1-1.42 1.4l-6-6a1 1 0 0 1 0-1.4l6-6a1 1 0 0 1 1.42 0z"/></svg>
          </button>
          <span class="paper-pagenum">
            <input v-model="pageInput" class="input page-input" :aria-label="t('common.current')" @keyup.enter="jumpTo" @blur="jumpTo" />
            <span>/ {{ pageCount }}</span>
          </span>
          <button class="icon-btn" :title="t('reader.nextPage')" :disabled="atLastPage" @click="nextPage">
            <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M9.3 5.3a1 1 0 0 1 1.4 0l6 6a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4-1.4l5.29-5.3-5.3-5.3a1 1 0 0 1 0-1.4z"/></svg>
          </button>
        </div>
        <span class="toolbar-sep" />

        <div class="toolbar-group toolbar-zoom">
          <template v-if="pdfLayout === 'original'">
            <button class="icon-btn" :aria-label="t('reader.zoomOut')" :title="`${t('reader.zoomOut')} (${primaryShortcutLabel} −)`" @click="zoomStep(-1)">−</button>
            <button class="dock-zoom" @click="zoomMenu = !zoomMenu">
              {{ zoom === 'fit-page' ? t('reader.fitPage') : zoom === 'fit-width' ? t('reader.fitWidth') : zoomPercentLabel(zoom as number) }}
              <span class="dock-caret">⌄</span>
            </button>
            <button class="icon-btn" :aria-label="t('reader.zoomIn')" :title="`${t('reader.zoomIn')} (${primaryShortcutLabel} +)`" @click="zoomStep(1)">＋</button>
          </template>
          <button v-else class="dock-zoom" @click="typographyOpen = !typographyOpen">
            Aa · {{ settings.readerPrefs.fontSize }}
            <span class="dock-caret">⌄</span>
          </button>
        </div>
        <span class="toolbar-sep" />

        <div class="toolbar-group toolbar-layout">
          <div class="reader-segment" role="group" :aria-label="t('reader.mode')">
            <button
              type="button"
              :class="{ active: mode === 'scroll' }"
              :aria-pressed="mode === 'scroll'"
              @click="switchMode('scroll')"
            >{{ t('reader.scrolled') }}</button>
            <button
              type="button"
              :class="{ active: mode === 'paged' }"
              :aria-pressed="mode === 'paged'"
              @click="switchMode('paged')"
            >{{ t('reader.paginated') }}</button>
          </div>
          <div class="reader-segment fit-segment" role="group" :aria-label="t('reader.fitHeight') + ' / ' + t('reader.fitWidth')">
            <button
              type="button"
              :class="{ active: zoom === 'fit-page' }"
              :aria-pressed="zoom === 'fit-page'"
              @click="setPagedFit('fitH')"
            >{{ t('reader.fitHeight') }}</button>
            <button
              type="button"
              :class="{ active: zoom === 'fit-width' }"
              :aria-pressed="zoom === 'fit-width'"
              @click="setPagedFit('fitW')"
            >{{ t('reader.fitWidth') }}</button>
          </div>
          <!-- 竖屏锁定单页滚动时对页 / 书籍视图不生效, 收起省出工具栏空间 -->
          <div v-if="!pdfEffective.portraitLocked" class="reader-segment page-view-segment no-phone" role="group" :aria-label="t('reader.pageView')">
            <button
              type="button"
              :class="{ active: spreadMode === 'single' }"
              :aria-label="t('reader.singlePage')"
              :title="t('reader.singlePage')"
              :aria-pressed="spreadMode === 'single'"
              @click="setSpreadMode('single')"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.25 3.5h9.5v13h-9.5z" /></svg>
            </button>
            <button
              type="button"
              :class="{ active: spreadMode === 'facing' }"
              :aria-label="t('reader.facingPages')"
              :title="t('reader.facingPages')"
              :aria-pressed="spreadMode === 'facing'"
              @click="setSpreadMode('facing')"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.75 4h6v12h-6zM11.25 4h6v12h-6z" /></svg>
            </button>
            <button
              type="button"
              :class="{ active: spreadMode === 'book' }"
              :aria-label="t('reader.bookView')"
              :title="t('reader.bookView')"
              :aria-pressed="spreadMode === 'book'"
              @click="setSpreadMode('book')"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 4.5c2.8-.5 5.1.1 7.5 1.8v10c-2.4-1.7-4.7-2.3-7.5-1.8zM17.5 4.5c-2.8-.5-5.1.1-7.5 1.8v10c2.4-1.7 4.7-2.3 7.5-1.8z" /></svg>
            </button>
          </div>
          <button
            type="button"
            class="reader-tool"
            :class="{ active: autoReading || autoPanel }"
            :aria-pressed="autoReading || autoPanel"
            :title="autoReading && !autoPanel ? t('reader.expandAutoControls') : t('reader.autoRead')"
            @click="toggleAutoPanel"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 5.25 7 4.75-7 4.75z" /></svg>
            <span>{{ autoReading ? t('reader.autoReading') : t('reader.autoRead') }}</span>
          </button>
          <button
            type="button"
            class="reader-tool"
            :class="{ active: ttsState !== 'stopped' || ttsPanel }"
            :aria-pressed="ttsState !== 'stopped' || ttsPanel"
            @click="openTTSPanel"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 8h3l3-3v10l-3-3H4zM13 7.2a4 4 0 0 1 0 5.6M14.9 5.4a6.5 6.5 0 0 1 0 9.2" /></svg>
            <span>{{ ttsState !== 'stopped' ? t('tts.readingNow') : t('tts.title') }}</span>
          </button>
        </div>

        <span class="toolbar-spacer" />
        <div class="toolbar-group toolbar-end">
          <button
            class="icon-btn"
            :class="{ 'icon-active': pdfSearchOpen }"
            :title="`${t('reader.searchInBook')} (${primaryShortcutLabel} F)`"
            :aria-pressed="pdfSearchOpen"
            @click="pdfSearchOpen ? closePdfSearch() : openPdfSearch()"
          >
            <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M10.5 3a7.5 7.5 0 1 0 4.55 13.46l3.75 3.75a1 1 0 0 0 1.4-1.42l-3.74-3.74A7.5 7.5 0 0 0 10.5 3zM5 10.5a5.5 5.5 0 1 1 11 0 5.5 5.5 0 0 1-11 0z"/></svg>
          </button>
          <button class="icon-btn no-phone" :title="`${t('reader.print')} (${primaryShortcutLabel} P)`" @click="printDocument">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M7 8V3h10v5M7 17H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7z"/></svg>
          </button>
          <button class="icon-btn no-phone" :title="`${t('reader.slideshow')} (F5)`" @click="enterPresentation">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 4h16v12H4zM9 20h6M12 16v4m-2.5-9V8l4 3-4 3z"/></svg>
          </button>
          <button class="icon-btn" :title="`${t('reader.fullscreen')} (F)`" @click="toggleFullscreen">
            <svg viewBox="0 0 24 24" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>
          </button>
          <div class="reader-more-wrap">
            <button
              class="icon-btn"
              :class="{ 'icon-active': moreMenu }"
              :title="t('reader.moreActions')"
              :aria-expanded="moreMenu"
              @click="moreMenu = !moreMenu"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>
            </button>
            <div v-if="moreMenu" class="reader-more-backdrop" @click="moreMenu = false" />
            <div v-if="moreMenu" class="reader-more-menu card" role="menu">
              <button role="menuitem" @click="saveDocumentAs">{{ t('reader.saveAs') }}</button>
              <button role="menuitem" @click="openDocumentFolder">{{ t('reader.openFolder') }}</button>
              <button role="menuitem" @click="openProperties">{{ t('reader.properties') }}</button>
              <button role="menuitem" @click="toggleDrawerTab('annotations'); moreMenu = false">{{ t('reader.comments') }}</button>
              <button
                role="menuitemcheckbox"
                class="more-check"
                :aria-checked="settings.reader.portraitScroll"
                :title="t('reader.portraitScrollTitle')"
                @click="settings.reader.portraitScroll = !settings.reader.portraitScroll; moreMenu = false"
              >
                <span>{{ t('reader.portraitScrollMenu') }}</span>
                <svg v-if="settings.reader.portraitScroll" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </div>
          </div>
          <button
            class="icon-btn shortcut-trigger no-phone"
            :class="{ 'icon-active': shortcutsOpen }"
            :title="`${t('reader.keyboardShortcuts')} (?)`"
            :aria-label="t('reader.keyboardShortcuts')"
            :aria-pressed="shortcutsOpen"
            @click="toggleShortcutGuide"
          >?</button>
        </div>
      </div>
    </header>

    <button
      v-if="isFullscreen && !presentationMode && !tocOpen"
      class="fullscreen-toc-toggle"
      :title="t('reader.toc')"
      :aria-label="t('reader.toc')"
      @click="setDrawerTab('toc')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M5 12h14M5 18h9" /></svg>
      <span>{{ t('reader.toc') }}</span>
    </button>

    <button
      v-if="isFullscreen"
      class="fullscreen-exit"
      :title="presentationMode ? t('reader.exitSlideshow') : t('reader.exitFullscreen')"
      :aria-label="presentationMode ? t('reader.exitSlideshow') : t('reader.exitFullscreen')"
      @click="presentationMode ? exitPresentation() : setFullscreen(false)"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
      <span>{{ presentationMode ? t('reader.exitSlideshow') : t('reader.exitFullscreen') }}</span>
    </button>

    <div v-if="presentationMode" class="presentation-controls" aria-live="polite">
      <button :disabled="atFirstPage" :aria-label="t('reader.prevPage')" @click="prevPage">‹</button>
      <span>{{ currentPage }} / {{ pageCount }}</span>
      <button :disabled="atLastPage" :aria-label="t('reader.nextPage')" @click="nextPage">›</button>
    </div>

    <AppModal v-if="propertiesOpen" :title="t('reader.propertiesTitle')" @close="propertiesOpen = false">
      <section class="document-dialog">
        <dl>
          <template v-for="row in propertyRows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </template>
        </dl>
        <footer>
          <button class="btn btn-sm" @click="propertiesOpen = false">{{ t('common.done') }}</button>
        </footer>
      </section>
    </AppModal>

    <!-- BabelDOC 整本重排版翻译面板 -->
    <div v-if="bd.open" class="bd-mask" @click.self="closeBabeldoc">
      <div class="bd-panel">
        <h3>{{ t('paper.bdTitle') }}</h3>
        <p class="bd-sub">{{ t('paper.bdDesc') }}</p>

        <p v-if="bd.phase === 'checking'" class="bd-line">{{ t('paper.bdChecking') }}</p>

        <template v-else-if="bd.phase === 'notfound'">
          <p class="bd-line">{{ t('paper.bdNotFound') }}</p>
          <div class="bd-cmd">
            <code>{{ INSTALL_CMD }}</code>
            <button class="btn btn-sm" @click="copyInstall">{{ t('paper.bdCopy') }}</button>
          </div>
          <p class="bd-hint">{{ t('paper.bdInstallHint') }}</p>
          <div class="bd-actions">
            <button class="btn btn-sm" @click="checkBabeldoc">{{ t('paper.bdRecheck') }}</button>
          </div>
        </template>

        <template v-else-if="bd.phase === 'ready'">
          <p class="bd-ok">✓ {{ bd.status?.version || 'babeldoc' }}</p>
          <p v-if="!bdProviderOk" class="bd-warn">{{ t('paper.bdTrialUnsupported') }}</p>
          <label class="bd-field">
            {{ t('paper.bdTargetLanguage') }}
            <AppSelect v-model="bd.targetLanguage" class="input" :aria-label="t('paper.bdTargetLanguage')" @change="onBdTargetLanguageChange">
              <option
                v-for="language in BABELDOC_TARGET_LANGUAGES"
                :key="language.code"
                :value="language.code"
              >
                {{ t(language.labelKey) }}
              </option>
            </AppSelect>
          </label>
          <section v-if="isPaper" class="bd-context">
            <div class="bd-context-head">
              <div>
                <strong>{{ t('paper.bdContextTitle') }}</strong>
                <span class="bd-context-source">{{ bdContextSourceLabel }}</span>
              </div>
              <span v-if="bdContext.approved" class="bd-approved">✓ {{ t('paper.bdContextApproved') }}</span>
            </div>
            <p class="bd-hint">{{ t('paper.bdContextDesc') }}</p>
            <div class="bd-context-tools">
              <button class="btn btn-sm" type="button" @click="useAbstractForBdContext">
                {{ t('paper.bdUseAbstract') }}
              </button>
            </div>
            <label class="bd-context-field">
              <span>{{ t('paper.bdContextSource') }}</span>
              <textarea
                v-model="bdContext.source"
                class="input"
                rows="4"
                :maxlength="PAPER_CONTEXT_SOURCE_CHAR_LIMIT"
                :placeholder="t('paper.bdContextSourcePh')"
                @input="onBdContextSourceInput"
              />
            </label>
            <p v-if="bdContext.error" class="bd-warn">{{ bdContext.error }}</p>
            <div class="bd-context-tools bd-context-generate">
              <button
                class="btn btn-sm"
                type="button"
                :disabled="!aiReady || !bdContext.source.trim() || bdContext.busy"
                @click="generateBdContext"
              >
                {{ bdContext.busy ? t('paper.bdGeneratingContext') : t('paper.bdGenerateContext') }}
              </button>
            </div>
            <div v-if="bdContext.english || bdContext.translation" class="bd-context-review">
              <p class="bd-hint">{{ t('paper.bdContextReviewHint') }}</p>
              <label class="bd-context-field">
                <span>{{ t('paper.bdEnglishContext') }}</span>
                <textarea v-model="bdContext.english" class="input" rows="5" :maxlength="PAPER_CONTEXT_REFERENCE_CHAR_LIMIT" @input="markBdContextDirty" />
              </label>
              <label class="bd-context-field">
                <span>{{ t('paper.bdTargetContext', { language: t(bdTargetLanguage.labelKey) }) }}</span>
                <textarea v-model="bdContext.translation" class="input" rows="5" :maxlength="PAPER_CONTEXT_REFERENCE_CHAR_LIMIT" @input="markBdContextDirty" />
              </label>
            </div>
          </section>
          <label class="bd-field">
            {{ t('paper.bdPages') }}
            <input v-model="bd.pages" class="input" :placeholder="t('paper.bdPagesPh')" />
          </label>
          <p class="bd-hint">{{ t('paper.bdTimeHint') }}</p>
          <div class="bd-actions">
            <button
              class="btn btn-sm btn-primary"
              :disabled="!bdProviderOk || !aiReady || bdContext.busy || !bdContextReady"
              @click="startBabeldoc"
            >
              {{ isPaper ? t('paper.bdConfirmStart') : t('paper.bdStart') }}
            </button>
          </div>
        </template>

      </div>
    </div>

    <div v-if="passwordPrompt" class="paper-state">
      <PdfPasswordPrompt :wrong="passwordPrompt.wrong" :attempt="passwordPrompt.attempt" @submit="pdfPassword.submit" @back="router.push(backTarget)" />
    </div>
    <div v-else-if="loading" class="paper-state">{{ t('reader.opening') }}</div>
    <div v-else-if="error" class="paper-state">
      <p>{{ error }}</p>
      <button v-if="pdfEngineCrashed" class="btn" @click="exportDiagnosticsFromError">{{ t('settings.diagnosticsExport') }}</button>
      <button v-if="pdfEngineCrashed" class="btn" @click="goToCommunity">{{ t('reader.pdfCrashJoinGroup') }}</button>
      <button class="btn" @click="router.push(backTarget)">{{ backLabel }}</button>
    </div>

    <div v-else class="paper-split">
      <!-- 目录 / 缩略图 / 标注复用稳定侧栏，切换内容时正文宽度不反复跳动。 -->
      <aside
        v-show="drawerOpen"
        class="side-drawer"
        :class="{ 'fullscreen-toc-drawer': isFullscreen && tocOpen && !presentationMode }"
      >
        <div class="drawer-head">
          <div class="drawer-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              :class="{ active: tocOpen }"
              :aria-selected="tocOpen"
              @click="setDrawerTab('toc')"
            >{{ t('reader.toc') }}</button>
            <button
              v-if="!isFullscreen"
              type="button"
              role="tab"
              :class="{ active: thumbnailOpen }"
              :aria-selected="thumbnailOpen"
              @click="setDrawerTab('thumbnails')"
            >{{ t('reader.thumbnails') }}</button>
            <button
              v-if="!isFullscreen"
              type="button"
              role="tab"
              :class="{ active: annoOpen }"
              :aria-selected="annoOpen"
              @click="setDrawerTab('annotations')"
            >{{ t('reader.highlightsTab') }}</button>
          </div>
          <button class="icon-btn" :title="t('common.close')" @click="closeDrawer" :aria-label="t('common.close')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
        </div>
        <div v-show="tocOpen" class="drawer-body">
          <TocList
            v-if="tocItems.length"
            :items="tocItems"
            :current-href="currentTocHref"
            @navigate="tocNavigate"
          />
          <p v-else class="drawer-empty">{{ t('paper.noOutline') }}</p>
        </div>
        <div
          v-show="thumbnailOpen"
          ref="thumbnailScroller"
          class="drawer-body thumbnail-drawer"
          role="tabpanel"
        >
          <button
            v-for="pageNum in pageCount"
            :key="pageNum"
            type="button"
            class="thumbnail-item"
            :class="{ active: currentPage === pageNum }"
            :data-thumbnail-page="pageNum"
            :aria-current="currentPage === pageNum ? 'page' : undefined"
            :aria-label="t('reader.thumbnailPage', { page: pageNum })"
            @click="thumbnailNavigate(pageNum)"
          >
            <span class="thumbnail-sheet" :style="thumbnailFrameStyle(pageNum)">
              <span class="thumbnail-skeleton" aria-hidden="true" />
              <span class="thumbnail-canvas" />
            </span>
            <span class="thumbnail-number">{{ pageNum }}</span>
          </button>
        </div>
        <div v-show="annoOpen" class="drawer-body">
          <p class="drawer-count">{{ t('reader.highlightsTab') }} · {{ highlights.length }}</p>
          <div v-for="a in sortedHighlights" :key="a.id" class="anno-item" @click="gotoAnnotation(a)">
            <span class="anno-dot" :style="{ background: HIGHLIGHT_COLORS[a.color] ?? a.color }" />
            <div class="anno-main">
              <p class="anno-text">{{ a.text }}</p>
              <p v-if="a.note" class="anno-note">{{ a.note }}</p>
              <span class="anno-page">P{{ decodeLoc(a.cfi)?.page }}</span>
            </div>
            <button class="icon-btn anno-act" :title="t('notes.copyOne')" :aria-label="t('notes.copyOne')" @click.stop="notes.copyOne(a)"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M8 3h9a2 2 0 0 1 2 2v11h-2V5H8V3zM5 7h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm0 2v11h9V9H5z"/></svg></button>
            <button class="icon-btn anno-act" :title="t('notes.makeCard')" :aria-label="t('notes.makeCard')" @click.stop="notes.cardFromAnnotation(a)"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v14h12V5H6zm2.6 3.2c.5-.6 1.3-1 2.1-1.1l.3 1.3c-.5.1-.9.4-1.1.8.9.2 1.5 1 1.5 1.9a2 2 0 0 1-2.1 2c-1.2 0-2-1-2-2.3 0-1 .4-1.9 1.3-2.6zm5 0c.5-.6 1.3-1 2.1-1.1l.3 1.3c-.5.1-.9.4-1.1.8.9.2 1.5 1 1.5 1.9a2 2 0 0 1-2.1 2c-1.2 0-2-1-2-2.3 0-1 .4-1.9 1.3-2.6zM8 15h8v2H8v-2z"/></svg></button>
            <button class="icon-btn anno-del" :title="t('reader.deleteHighlight')" @click.stop="removeAnnotation(a)" :aria-label="t('reader.deleteHighlight')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
          </div>
          <p v-if="!highlights.length" class="drawer-empty">{{ t('reader.highlightEmptyHint') }}</p>
          <div class="anno-foot">
            <button v-if="highlights.length" class="btn btn-sm btn-primary anno-copy-all" @click="notes.copyAll()">{{ t('notes.copyAll', { n: highlights.length }) }}</button>
            <button v-if="highlights.length" class="btn btn-sm" @click="notes.openExport()">{{ t('notes.export') }}</button>
            <NotesImportButton :busy="notes.importing" @pick="notes.importMarkdown" />
          </div>
        </div>
      </aside>

      <!-- 左: 原文 PDF 连续滚动 (划词 / 高亮 / 链接跳转) + 底部悬浮工具条 -->
      <div class="pane-left-wrap">
        <section v-if="pdfSearchOpen" class="pdf-search card" role="search">
          <svg class="pdf-search-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.5 3a7.5 7.5 0 1 0 4.55 13.46l3.75 3.75a1 1 0 0 0 1.4-1.42l-3.74-3.74A7.5 7.5 0 0 0 10.5 3zM5 10.5a5.5 5.5 0 1 1 11 0 5.5 5.5 0 0 1-11 0z"/></svg>
          <input
            ref="pdfSearchInput"
            v-model="pdfSearchQuery"
            class="pdf-search-input"
            type="search"
            :placeholder="t('reader.searchPdfPlaceholder')"
            @input="schedulePdfSearch"
            @keydown="onPdfSearchKeydown"
          />
          <button
            type="button"
            class="pdf-search-option"
            :class="{ active: pdfSearchMatchCase }"
            :title="t('reader.matchCase')"
            :aria-pressed="pdfSearchMatchCase"
            @click="togglePdfSearchOption('case')"
          >Aa</button>
          <button
            type="button"
            class="pdf-search-option pdf-search-whole"
            :class="{ active: pdfSearchWholeWord }"
            :title="t('reader.wholeWord')"
            :aria-pressed="pdfSearchWholeWord"
            @click="togglePdfSearchOption('word')"
          >ab</button>
          <span class="pdf-search-status">{{ pdfSearchStatus }}</span>
          <button
            type="button"
            :title="t('reader.previousResult')"
            :disabled="!pdfSearchResults.length"
            @click="activatePdfSearchHit(pdfSearchActive - 1)"
          >↑</button>
          <button
            type="button"
            :title="t('reader.nextResult')"
            :disabled="!pdfSearchResults.length"
            @click="activatePdfSearchHit(pdfSearchActive + 1)"
          >↓</button>
          <button type="button" :title="t('reader.closeSearch')" @click="closePdfSearch">×</button>
        </section>

        <!-- 流式阅读：复用 PDF 文本层与阅读偏好，按原页保留跳转锚点。 -->
        <div
          v-if="pdfLayout === 'reflow'"
          ref="reflowScroller"
          class="reflow-scroll"
          :style="reflowStyle"
          @scroll.passive="onReflowScroll"
          @click="onViewportClick"
        >
          <div v-if="reflowBuilding" class="reflow-progress">
            {{ t('reader.reflowBuilding', { current: reflowProcessed, total: pageCount }) }}
          </div>
          <article v-if="reflowPages.length" class="reflow-article">
            <section
              v-for="page in reflowPages"
              :key="page.page"
              class="reflow-page"
              :data-reflow-page="page.page"
            >
              <button class="reflow-page-link" @click="openOriginalPage(page.page)">
                {{ t('reader.originalPage', { page: page.page }) }}
              </button>
              <template v-for="p in page.paras" :key="p.id">
                <h2 v-if="isReflowHeading(p)" class="reflow-heading">{{ p.text }}</h2>
                <p v-else>{{ p.text }}</p>
              </template>
            </section>
          </article>
          <div v-else-if="reflowBuilt || reflowError" class="reflow-empty">
            <strong>{{ t('reader.reflowNoText') }}</strong>
            <span>{{ t('reader.reflowNoTextHint') }}</span>
            <small v-if="reflowError">{{ reflowError }}</small>
            <button class="btn btn-sm" @click="switchPdfLayout('original')">{{ t('reader.originalPdf') }}</button>
          </div>
        </div>

        <!-- 藏书默认翻页适高；双页时显示当前 1-2 / 3-4 页组。 -->
        <div
          v-else-if="bookPaged"
          ref="pagedBox"
          class="paged-box"
          :class="{ 'is-fit-width': zoom === 'fit-width', 'is-fit-height': zoom === 'fit-page' }"
          @pointerdown="onScrollerPointerDown"
          @dblclick="onScrollerDblClick"
          @wheel="onPdfWheel"
          @touchstart="onPdfTouchStart"
          @touchmove="onPdfTouchMove"
          @touchend="onPdfTouchEnd"
          @scroll.passive="scheduleCurrentTocPositionUpdate"
          @click="onViewportClick"
          @contextmenu.prevent
        >
          <div class="spread-host">
            <div
              v-for="n in pagedPages"
              :key="n"
              class="p-holder"
              :data-page="n"
              :style="holderStyleFor(n)"
              @click="onHolderClick($event, n)"
            >
              <span class="p-num">{{ n }}</span>
              <div class="p-canvas" />
              <div class="p-search">
                <div
                  v-for="match in pdfSearchRectsByPage.get(n) ?? []"
                  :key="match.key"
                  class="p-search-rect"
                  :class="{ active: match.active }"
                  :style="pdfSearchRectStyle(n, match.rect)"
                />
              </div>
              <div class="p-hl">
                <div v-for="h in pageHls.get(n) ?? []" :key="h.key" class="p-hl-rect" :style="hlStyle(n, h.r, h.a.color)" />
              </div>
              <div v-if="liveRects && liveRects.page === n" class="p-sel">
                <div
                  v-for="(r, i) in liveRects.rects"
                  :key="i"
                  class="p-sel-rect"
                  :style="liveRectStyle(n, r)"
                />
              </div>
              <div class="p-links" />
            </div>
          </div>
        </div>

        <div
          v-else
          ref="scroller"
          class="pane pane-left"
          :class="{ 'is-fit-width': zoom === 'fit-width', 'is-fit-height': zoom === 'fit-page' }"
          @pointerdown="onScrollerPointerDown"
          @dblclick="onScrollerDblClick"
          @wheel="onPdfWheel"
          @touchstart="onPdfTouchStart"
          @touchmove="onPdfTouchMove"
          @touchend="onPdfTouchEnd"
          @click="onViewportClick"
          @contextmenu.prevent
        >
          <div v-for="group in scrollPageGroups" :key="group.join('-')" class="scroll-spread-host">
            <div
              v-for="n in group"
              :key="n"
              class="p-holder"
              :data-page="n"
              :style="holderStyleFor(n)"
              @click="onHolderClick($event, n)"
            >
              <span class="p-num">{{ n }}</span>
              <div class="p-canvas" />
              <div class="p-search">
                <div
                  v-for="match in pdfSearchRectsByPage.get(n) ?? []"
                  :key="match.key"
                  class="p-search-rect"
                  :class="{ active: match.active }"
                  :style="pdfSearchRectStyle(n, match.rect)"
                />
              </div>
              <div class="p-hl">
                <div v-for="h in pageHls.get(n) ?? []" :key="h.key" class="p-hl-rect" :style="hlStyle(n, h.r, h.a.color)" />
              </div>
              <!-- PDFium 几何选区 -->
              <div v-if="liveRects && liveRects.page === n" class="p-sel">
                <div
                  v-for="(r, i) in liveRects.rects"
                  :key="i"
                  class="p-sel-rect"
                  :style="liveRectStyle(n, r)"
                />
              </div>
              <div class="p-links" />
            </div>
          </div>
        </div>

        <!-- 缩放档位菜单 -->
        <div v-if="zoomMenu && pdfLayout === 'original'" class="zoom-backdrop" @click="zoomMenu = false" />
        <div v-if="zoomMenu && pdfLayout === 'original'" class="zoom-menu card">
          <button
            v-for="p in ZOOM_PRESETS"
            :key="p"
            class="zoom-item"
            :class="{ active: typeof zoom === 'number' && Math.abs((zoom as number) - p) < 0.001 }"
            @click="pickZoom(p)"
          >{{ zoomPercentLabel(p) }}</button>
          <button class="zoom-item" :class="{ active: zoom === 'fit-page' }" @click="pickZoom('fit-page')">
            {{ t('reader.fitPage') }}
          </button>
          <button class="zoom-item" :class="{ active: zoom === 'fit-width' }" @click="pickZoom('fit-width')">
            {{ t('reader.fitWidth') }}
          </button>
        </div>

        <div v-if="shortcutsOpen" class="zoom-backdrop" @click="shortcutsOpen = false" />
        <section
          v-if="shortcutsOpen"
          ref="shortcutMenu"
          class="shortcut-menu card"
          role="dialog"
          tabindex="0"
          :aria-label="t('reader.keyboardShortcuts')"
          @keydown="onShortcutGuideKeydown"
        >
          <header class="shortcut-head">
            <strong>{{ t('reader.keyboardShortcuts') }}</strong>
            <button class="icon-btn" :aria-label="t('common.close')" @click="shortcutsOpen = false">×</button>
          </header>
          <div v-for="row in shortcutRows" :key="row.id" class="shortcut-row">
            <span class="shortcut-keys">
              <template v-for="(combo, comboIndex) in row.shortcuts" :key="combo.join('-')">
                <span v-if="comboIndex" class="shortcut-or">/</span>
                <span class="shortcut-combo">
                  <template v-for="(key, keyIndex) in combo" :key="key">
                    <span v-if="keyIndex" class="shortcut-plus">+</span>
                    <kbd>{{ key }}</kbd>
                  </template>
                </span>
              </template>
            </span>
            <span>{{ row.label }}</span>
          </div>
        </section>

        <div v-if="typographyOpen && pdfLayout === 'reflow'" class="zoom-backdrop" @click="typographyOpen = false" />
        <div v-if="typographyOpen && pdfLayout === 'reflow'" class="reflow-settings card">
          <label>
            <span>{{ t('reader.fontSize') }}</span>
            <input :value="settings.readerPrefs.fontSize" @input="settings.setReaderPreference('fontSize', Number(($event.target as HTMLInputElement).value))" type="range" min="12" max="36" step="1" />
            <strong>{{ settings.readerPrefs.fontSize }}</strong>
          </label>
          <label>
            <span>{{ t('reader.lineHeight') }}</span>
            <input :value="settings.readerPrefs.lineHeight" @input="settings.setReaderPreference('lineHeight', Number(($event.target as HTMLInputElement).value))" type="range" min="1.2" max="2.6" step="0.1" />
            <strong>{{ settings.readerPrefs.lineHeight.toFixed(1) }}</strong>
          </label>
          <label>
            <span>{{ t('reader.font') }}</span>
            <AppSelect v-model="settings.reader.fontFamily" class="input" :aria-label="t('reader.font')">
              <option v-for="font in FONT_FAMILIES" :key="font.value" :value="font.value">{{ t(font.labelKey) }}</option>
              <option v-for="font in settings.customFonts" :key="font.file" :value="`custom:${font.name}`">{{ font.name }}</option>
            </AppSelect>
          </label>
          <div class="reflow-theme-row">
            <span>{{ t('reader.theme') }}</span>
            <button
              v-for="choice in READER_THEME_CHOICES"
              :key="choice.name"
              :class="{ active: settings.reader.theme === choice.name }"
              :style="{ background: choice.bg, color: choice.fg }"
              :title="choice.name === 'auto' ? t('reader.themeAuto') : choice.name"
              @click="settings.reader.theme = choice.name"
            >Aa</button>
          </div>
        </div>
      </div>

      <!-- 分栏拖拽把手 -->
      <div v-if="rightTab" class="splitter" @pointerdown.prevent="startSplit" />

      <!-- 右: 翻译 (版式对照 / 段落列表) / AI 辅读
           标签切换在顶栏 (再点当前项即关闭), 面板内不再重复一排标签 -->
      <div v-if="rightTab" ref="rightPane" class="pane-right" :style="rightPaneStyle">
        <PaperAgentSidebar
          v-if="rightTab === 'agent' && meta"
          :paper-id="bookId"
          :meta="meta"
          :page-count="pageCount"
          :current-page="currentPage"
          :selection="selection ? { page: selection.page, text: selection.text } : null"
          :annotations="annotations"
          :page-text="agentPageText"
          @close="closeRight"
        />

        <div v-else-if="!aiReady" class="rt-body">
          <div class="chat-head ai-top">
            <strong>{{ t('paper.translationTitle') }}</strong>
            <span style="flex: 1" />
            <button class="icon-btn" :title="t('common.close')" @click="closeRight" :aria-label="t('common.close')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
          </div>
          <div class="pt-setup">
            <p>{{ t('paper.setupHint') }}</p>
            <button class="btn btn-sm btn-primary" @click="router.push({ path: '/settings', query: { section: 'ai' } })">{{ t('ai.goSettings') }}</button>
          </div>
        </div>

        <!-- 翻译: 版式对照连续滚动 (独立于左栏) / 段落列表 -->
        <template v-else>
          <div class="rt-body rt-translate">
            <div class="pt-head">
              <span class="pt-page">P{{ mirCur }} / {{ pageCount }}</span>
              <span style="flex: 1" />
              <span class="pm-switch">
                <button :class="{ active: viewMode === 'mirror' }" @click="setMode('mirror')">{{ t('paper.viewMirror') }}</button>
                <button :class="{ active: viewMode === 'cards' }" @click="setMode('cards')">{{ t('paper.viewCards') }}</button>
              </span>
              <button v-if="translatingPage" class="pt-act" @click="cancelTranslate">{{ t('paper.cancelTranslate') }}</button>
              <button v-else class="pt-act" @click="runTranslateFor(mirCur, true)">{{ t('paper.retranslate') }}</button>
              <span v-if="translatingPage" class="pt-busy">{{ t('paper.translating') }} P{{ translatingPage }}</span>
              <button class="icon-btn" :title="t('common.close')" @click="closeRight" :aria-label="t('common.close')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
            </div>
            <p v-if="curMir && !curMir.paras.length" class="pt-empty">
              {{ t('paper.noText') }}
              <span v-if="curMir.err" class="pt-errdetail">{{ curMir.err }}</span>
            </p>

            <!-- 版式对照: 原页做底, 译文按原位铺回; 滚到哪页停稳即翻译哪页 -->
            <div v-show="effectiveMode === 'mirror'" ref="mirScroller" class="mp-scroll" :title="t('paper.blockHint')">
              <div v-for="n in pageCount" :key="n" class="mp-holder" :data-mp="n" :style="mirHolderStyle">
                <span class="p-num">{{ n }}</span>
                <div class="mp-canvas" />
                <div
                  v-for="blk in blocksOf(n)"
                  :key="blk.id"
                  class="pm-block"
                  :class="{ 'pm-original': blk.orig }"
                  :style="blk.style"
                  @click="toggleBlock(n, blk.id)"
                >{{ blk.text }}</div>
              </div>
            </div>

            <!-- 段落列表 (对照视图当前页) -->
            <div v-show="effectiveMode === 'cards'" class="cards-scroll">
              <div v-for="p in curMir?.paras ?? []" :key="p.id" class="pt-card">
                <div class="pt-zh">
                  <template v-if="curMir && trText(curMir, p.id)">{{ trText(curMir, p.id) }}</template>
                  <span v-else-if="translatingPage === mirCur" class="pt-pending">{{ t('paper.translating') }}</span>
                  <span v-else class="pt-pending">{{ origText(p).slice(0, 120) }}</span>
                </div>
                <button class="pt-toggle" @click="toggleOriginal(p.id)">
                  {{ expanded.has(p.id) ? t('paper.hideOriginal') : t('paper.showOriginal') }}
                </button>
                <p v-if="expanded.has(p.id)" class="pt-en">{{ origText(p) }}</p>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- 划词浮条: 高亮 / 想法 / 复制 / AI 翻译 -->
    <div
      v-if="selection"
      class="sel-bar"
      :style="selBarStyle"
      role="toolbar"
      :aria-label="t('reader.selectionActions')"
      @mousedown.prevent
    >
      <div class="sel-colors" role="group" :aria-label="t('reader.highlight')">
        <button
          v-for="(hex, name) in HIGHLIGHT_COLORS"
          :key="name"
          type="button"
          class="sel-color"
          :title="`${t('reader.highlight')} · ${t(`reader.highlightColor.${name}`)}`"
          :aria-label="`${t('reader.highlight')} · ${t(`reader.highlightColor.${name}`)}`"
          @click="addHighlight(name as string)"
        >
          <span class="sel-color-dot" :style="{ background: hex }" />
        </button>
      </div>
      <span class="sel-sep" />
      <button type="button" class="sel-act" @click="addHighlight('yellow', true)">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.25 3.75h11.5v9H9l-3.25 2.7v-2.7h-1.5z" /><path d="M10 6.25v4M8 8.25h4" /></svg>
        <span>{{ t('reader.writeNote') }}</span>
      </button>
      <button type="button" class="sel-act sel-act-ai" @click="translateSelection(selection)">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10.2 2.75c.45 3.2 1.85 4.6 5.05 5.05-3.2.45-4.6 1.85-5.05 5.05-.45-3.2-1.85-4.6-5.05-5.05 3.2-.45 4.6-1.85 5.05-5.05Z" /><path d="M15.15 12.65c.2 1.45.85 2.1 2.3 2.3-1.45.2-2.1.85-2.3 2.3-.2-1.45-.85-2.1-2.3-2.3 1.45-.2 2.1-.85 2.3-2.3Z" /></svg>
        <span>{{ isPaper ? t('paper.selTranslateBtn') : t('ai.explain') }}</span>
      </button>
      <button v-if="isPaper && bdSupported" type="button" class="sel-act" @click="useSelectionAsBdContext">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4.25h12v11.5H4z" /><path d="M7 7.25h6M7 10h6M7 12.75h3.5" /></svg>
        <span>{{ t('paper.bdUseSelection') }}</span>
      </button>
      <button type="button" class="sel-act" @click="copySelection">
        <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="6.25" y="6.25" width="9.5" height="9.5" rx="1.75" /><path d="M13.75 6.25v-1.5a1.5 1.5 0 0 0-1.5-1.5h-7.5a1.5 1.5 0 0 0-1.5 1.5v7.5a1.5 1.5 0 0 0 1.5 1.5h1.5" /></svg>
        <span>{{ t('paper.copy') }}</span>
      </button>
      <button type="button" class="sel-act" @click="notes.cardFromSelection(selection!.text, t('notes.page', { n: selection!.page })); selection = null">
        <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4.25" y="3.25" width="11.5" height="13.5" rx="1.75" /><path d="M7 12.75h6M7.5 7.5c.6-.8 1.3-1 1.8-1M10.5 7.5c.6-.8 1.3-1 1.8-1" /></svg>
        <span>{{ t('notes.makeCard') }}</span>
      </button>
      <span class="sel-sep sel-sep-end" />
      <button type="button" class="sel-close" :aria-label="t('common.close')" :title="t('common.close')" @click="selection = null">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.75 5.75 8.5 8.5M14.25 5.75l-8.5 8.5" /></svg>
      </button>
    </div>

    <!-- 划词翻译浮卡 (流式) -->
    <div v-if="selTr" class="sel-tr card" :style="selTrStyle">
      <div class="sel-tr-head">
        <strong>{{ isPaper ? t('paper.selTranslate') : t('ai.explain') }}</strong>
        <span v-if="selTr.busy" class="pt-busy">{{ t(isPaper ? 'paper.translating' : 'ai.explaining') }}</span>
        <span style="flex: 1" />
        <button class="icon-btn" :title="t('paper.copy')" :aria-label="t('paper.copy')" :disabled="!selTr.out" @click="copySelTr">⧉</button>
        <button class="icon-btn" :aria-label="t('common.close')" @click="closeSelTr"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
      </div>
      <p class="sel-tr-src">{{ selTr.src }}</p>
      <!-- 藏书 PDF 的划词解读是对话回答, 按 Markdown 显示; 论文划词是译文, 保持纯文本 -->
      <ChatMarkdown v-if="selTr.out && !isPaper" class="sel-tr-out" :text="selTr.out" :streaming="selTr.busy" />
      <p v-else-if="selTr.out || !selTr.error" class="sel-tr-out">{{ selTr.out || '…' }}</p>
      <!-- 出错: 原因留在卡片里, 可以重试 (以前只弹一下提示, 卡片停在「…」) -->
      <div v-if="selTr.error" class="sel-tr-error" role="alert">
        <p>{{ t(isPaper ? 'paper.translateFailed' : 'ai.requestFailed') }}</p>
        <p class="sel-tr-error-detail">{{ selTr.error }}</p>
        <button type="button" class="btn btn-sm" :disabled="selTr.busy" @click="retrySelTr">{{ t('ai.retry') }}</button>
      </div>
    </div>

    <!-- 高亮想法编辑浮层 -->
    <AppModal v-if="activeAnnotation" :title="t('reader.writeNote')" @close="activeAnnotation = null">
    <div class="anno-pop">
      <p class="quote">{{ activeAnnotation.text }}</p>
      <textarea
        v-model="noteDraft"
        class="note-input input"
        rows="3"
        :placeholder="t('reader.notePlaceholder')"
        :aria-label="t('reader.notePlaceholder')"
      />
      <div class="pop-actions">
        <button class="btn btn-sm btn-danger" @click="removeAnnotation(activeAnnotation)">{{ t('reader.deleteHighlight') }}</button>
        <button
          v-if="activeAnnotation.text?.trim()"
          class="btn btn-sm"
          :disabled="noteDraft !== (activeAnnotation.note ?? '')"
          @click="translateHighlight(activeAnnotation)"
        >{{ isPaper ? t('paper.selTranslateBtn') : t('ai.explain') }}</button>
        <button class="btn btn-sm" @click="notes.copyOne(activeAnnotation)">{{ t('notes.copyOne') }}</button>
        <button class="btn btn-sm" @click="notes.cardFromAnnotation(activeAnnotation); activeAnnotation = null">{{ t('notes.makeCard') }}</button>
        <span style="flex: 1" />
        <button class="btn btn-sm" @click="activeAnnotation = null">{{ t('common.cancel') }}</button>
        <button class="btn btn-sm btn-primary" @click="saveNote">{{ t('reader.saveNote') }}</button>
      </div>
    </div>

    </AppModal>

    <PdfOcrDialog
      v-if="scanFile"
      :book-id="bookId"
      :file="scanFile"
      :pages="pageCount"
      @close="scanFile = null"
      @ready="enterEbook"
    />
    <NotesExportDialog
      v-if="notes.exportOpen && meta"
      :book="notes.book"
      :items="notes.noteItems"
      :lang="textLang(settings.language)"
      @close="notes.exportOpen = false"
    />
    <QuoteCardDialog v-if="notes.card && cardCover !== undefined" :data="notes.card" :cover-url="cardCover || undefined" @close="notes.card = null" />

    <!-- 引文/目录跳转后返回原位 -->
    <button v-if="backStack.length" class="back-pill card" @click="goBack">
      ↩ {{ t('paper.jumpBack') }}
    </button>

    <!-- 听书控制条 (藏书 PDF) -->
    <div v-if="ttsPanel" class="tts-panel card">
      <p v-if="reconnecting" role="status">{{ t('tts.reconnecting') }}</p>
      <div class="tts-row">
        <button
          class="btn btn-sm btn-primary"
          @click="ttsState === 'playing' ? pauseTTS() : ttsState === 'paused' ? resumeTTS() : startTTS()"
        >
          <template v-if="ttsState === 'playing'"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 5a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 8 5zm8 0a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 16 5z"/></svg>{{ t('common.pause') }}</template>
          <template v-else><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8.5 5.2a1 1 0 0 1 1.02.03l9 5.95a1 1 0 0 1 0 1.66l-9 5.95A1 1 0 0 1 8 17.95V6.05a1 1 0 0 1 .5-.85z"/></svg>{{ ttsState === 'paused' ? t('common.resume') : t('tts.startReading') }}</template>
        </button>
        <button class="btn btn-sm" :disabled="ttsState === 'stopped'" @click="stopTTS"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/></svg>{{ t('common.stop') }}</button>
        <button class="icon-btn tts-close" :title="t('common.close')" @click="ttsPanel = false; stopTTS()" :aria-label="t('common.close')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
      </div>
      <div>{{ t('tts.sleep') }} {{ countdown }}</div>
      <SleepControls :mode="sleepMode" @select="setSleep" />
      <div class="tts-row tts-rate-row">
        <label>{{ t('tts.rate') }}</label>
        <LevelSlider
          v-model="settings.ttsRate"
          :min="TTS_RATE_MIN"
          :max="TTS_RATE_MAX"
          :step="0.05"
          :stops="TTS_RATE_STOPS.map(v => ({ value: v, label: v === 1 ? t('tts.rateNormal') : rateText(v), minor: TTS_RATE_MINOR_STOPS.includes(v) }))"
          :label="t('tts.rate')"
        />
        <span class="tts-value">{{ rateText(settings.ttsRate) }}</span>
      </div>
      <button class="tts-voice-row" @click="voiceSheet = true">
        <span>{{ t('tts.voice') }}</span>
        <strong>{{ voiceSummary }}</strong>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
      <p v-if="unavailableVoice" class="tts-local-hint" role="status">{{ unavailableVoice }}</p>
      <VoicePickerSheet v-if="voiceSheet" :busy="ttsState !== 'stopped'" @close="voiceSheet = false" />
    </div>

    <!-- 自动翻页控制条：运行后自动收起到顶部状态按钮，避免遮挡正文。 -->
    <Transition name="auto-float">
      <section
        v-if="autoPanel"
        class="auto-panel card"
        :aria-label="t('reader.autoRead')"
        @pointerenter="cancelAutoPanelCollapse"
        @pointerleave="scheduleAutoPanelCollapse(1800)"
        @focusin="cancelAutoPanelCollapse"
        @focusout="scheduleAutoPanelCollapse(1800)"
      >
        <button class="btn btn-sm auto-toggle" :class="{ 'btn-active': autoReading }" @click="autoReading ? stopAutoRead() : startAutoRead()">
          <template v-if="autoReading"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 5a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 8 5zm8 0a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 16 5z"/></svg>{{ t('common.pause') }}</template>
          <template v-else><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8.5 5.2a1 1 0 0 1 1.02.03l9 5.95a1 1 0 0 1 0 1.66l-9 5.95A1 1 0 0 1 8 17.95V6.05a1 1 0 0 1 .5-.85z"/></svg>{{ t('common.start') }}</template>
        </button>
        <label>{{ t('reader.speed') }}</label>
        <LevelSlider
          class="auto-speed-slider"
          :model-value="speedPosition(settings.autoReadSeconds)"
          :min="1"
          :max="AUTO_SPEED_STEPS"
          :step="1"
          :stops="AUTO_SPEED_LEVELS.map(l => ({ value: l.position, label: t(l.key) }))"
          :value-text="String(speedPosition(settings.autoReadSeconds))"
          :label="t('reader.speed')"
          @update:model-value="settings.autoReadSeconds = secondsAtPosition($event)"
        />
        <button class="icon-btn auto-collapse" :title="t('reader.collapseControls')" @click="collapseAutoPanel">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="m5.5 7.5 4.5 4.5 4.5-4.5" /></svg>
        </button>
        <button class="icon-btn" :title="t('common.stop')" @click="autoPanel = false; stopAutoRead()" :aria-label="t('common.stop')"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 6.3a1 1 0 0 1 1.4 0L12 10.58l4.3-4.3a1 1 0 1 1 1.4 1.42L13.42 12l4.3 4.3a1 1 0 0 1-1.42 1.4L12 13.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L10.58 12l-4.3-4.3a1 1 0 0 1 0-1.4z"/></svg></button>
      </section>
    </Transition>

    <template v-if="isPhone && !loading && !error && !presentationMode">
      <!-- 手机面板为底部抽屉, 点遮罩收起 -->
      <div v-if="phoneSheetOpen" class="phone-scrim" aria-hidden="true" @click="closePhoneSheets" />

      <!-- 手机底栏: 页码进度 + 常用入口 -->
      <footer class="phone-footer" :class="{ hidden: !phoneBars }">
        <div class="phone-progress">
          <button class="icon-btn" :title="t('reader.prevPage')" :aria-label="t('reader.prevPage')" :disabled="atFirstPage" @click="prevPage">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M14.7 5.3a1 1 0 0 1 0 1.4L9.42 12l5.3 5.3a1 1 0 0 1-1.42 1.4l-6-6a1 1 0 0 1 0-1.4l6-6a1 1 0 0 1 1.42 0z"/></svg>
          </button>
          <div class="phone-slider-wrap">
            <input
              class="phone-slider"
              type="range"
              min="1"
              :max="Math.max(1, pageCount)"
              step="1"
              :value="phonePage"
              :aria-label="t('reader.progress')"
              :aria-valuetext="`${phonePage} / ${pageCount}`"
              @input="onPhoneSlideInput"
              @change="onPhoneSlideChange"
              @blur="slidePage = null"
            />
            <div
              v-if="slidePage !== null"
              class="phone-slide-bubble"
              :style="{ left: `clamp(64px, ${pageCount > 1 ? ((slidePage - 1) / (pageCount - 1)) * 100 : 0}%, calc(100% - 64px))` }"
              aria-hidden="true"
            >
              <strong v-if="tocLabelAt(slidePage)">{{ tocLabelAt(slidePage) }}</strong>
              <span>{{ slidePage }} / {{ pageCount }}</span>
            </div>
          </div>
          <button class="icon-btn" :title="t('reader.nextPage')" :aria-label="t('reader.nextPage')" :disabled="atLastPage" @click="nextPage">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M9.3 5.3a1 1 0 0 1 1.4 0l6 6a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4-1.4l5.29-5.3-5.3-5.3a1 1 0 0 1 0-1.4z"/></svg>
          </button>
          <button
            class="phone-page-label"
            :class="{ active: phoneJump }"
            :title="t('reader.jumpTo')"
            :aria-label="`${t('reader.jumpTo')} · ${currentPage} / ${pageCount}`"
            :aria-expanded="phoneJump"
            @click="togglePhoneJump"
          >
            <b>{{ currentPage }}</b><span>/{{ pageCount }}</span>
          </button>
        </div>
        <nav class="phone-dock" :aria-label="t('reader.readerTools')">
          <button :class="{ active: tocOpen }" @click="phoneDock('toc')">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M4 6a1 1 0 0 1 1-1h1a1 1 0 0 1 0 2H5a1 1 0 0 1-1-1zm5 0a1 1 0 0 1 1-1h9a1 1 0 1 1 0 2h-9a1 1 0 0 1-1-1zM4 12a1 1 0 0 1 1-1h1a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm5 0a1 1 0 0 1 1-1h9a1 1 0 1 1 0 2h-9a1 1 0 0 1-1-1zM4 18a1 1 0 0 1 1-1h1a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm5 0a1 1 0 0 1 1-1h9a1 1 0 1 1 0 2h-9a1 1 0 0 1-1-1z"/></svg>
            <span>{{ t('reader.toc') }}</span>
          </button>
          <button :class="{ active: thumbnailOpen }" @click="phoneDock('thumbnails')">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4.5 4h6v7h-6zM13.5 4h6v4.5h-6zM13.5 11.5h6V20h-6zM4.5 14h6v6h-6z"/></svg>
            <span>{{ t('reader.thumbnails') }}</span>
          </button>
          <button :class="{ active: annoOpen }" @click="phoneDock('annotations')">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19a1 1 0 0 1 1 1v15a2 2 0 0 1-2 2H6.5A2.5 2.5 0 0 1 4 18.5v-13zM6.5 5a.5.5 0 0 0-.5.5v11.34c.16-.05.33-.08.5-.08H18V5H6.5z"/></svg>
            <span>{{ t('reader.dockNotes') }}</span>
          </button>
          <button :class="{ active: ttsPanel || ttsState !== 'stopped' }" @click="phoneDock('tts')">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 3a7 7 0 0 0-7 7v1.1A3.5 3.5 0 0 0 3 14.5v2A3.5 3.5 0 0 0 6.5 20H8a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-.9A5 5 0 0 1 12 5a5 5 0 0 1 4.9 6H16a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1.5a3.5 3.5 0 0 0 3.5-3.5v-2a3.5 3.5 0 0 0-2-3.16V10a7 7 0 0 0-7-7z"/></svg>
            <span>{{ t('tts.title') }}</span>
          </button>
          <button :class="{ active: displaySheet || autoReading }" @click="phoneDock('display')">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M6 3.5h8.5L18 7v13.5H6zM14 3.5V7.5h4M9 12h6M9 15.5h6"/></svg>
            <span>{{ t('reader.dockDisplay') }}</span>
          </button>
        </nav>
      </footer>
      <button
        v-if="!phoneBars && !phoneSheetOpen"
        type="button"
        class="phone-menu-fab"
        :title="t('reader.moreActions')"
        :aria-label="t('reader.moreActions')"
        @click="showPhoneMenu"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M6 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>
        <span>{{ t('reader.moreActions') }}</span>
      </button>

      <!-- 跳页: 输入页码 -->
      <form v-if="phoneJump" class="phone-jump card" role="dialog" :aria-label="t('reader.jumpTo')" @submit.prevent="confirmPhoneJump">
        <input
          ref="phoneJumpInput"
          v-model="pageInput"
          class="input"
          inputmode="numeric"
          enterkeyhint="go"
          autocomplete="off"
          :aria-label="t('reader.jumpPagePlaceholder')"
          :placeholder="t('reader.jumpPagePlaceholder')"
          @keydown.esc.prevent="phoneJump = false"
        />
        <span class="phone-jump-total">/ {{ pageCount }}</span>
        <button class="btn btn-primary btn-sm" type="submit">{{ t('reader.jumpGo') }}</button>
      </form>

      <!-- 显示: 翻页方式 / 适配 / 缩放 / 自动翻页 -->
      <section v-if="displaySheet" class="phone-sheet display-sheet card" role="dialog" :aria-label="t('reader.pdfDisplay')">
        <h3>{{ t('reader.pdfDisplay') }}</h3>
        <div class="display-row">
          <span>{{ t('reader.mode') }}</span>
          <div class="seg">
            <button type="button" :class="{ active: mode === 'scroll' }" :aria-pressed="mode === 'scroll'" @click="switchMode('scroll')">{{ t('reader.scrolled') }}</button>
            <button type="button" :class="{ active: mode === 'paged' }" :aria-pressed="mode === 'paged'" @click="switchMode('paged')">{{ t('reader.paginated') }}</button>
          </div>
        </div>
        <template v-if="pdfLayout === 'original'">
          <div class="display-row">
            <span>{{ t('reader.pdfFit') }}</span>
            <div class="seg">
              <button type="button" :class="{ active: zoom === 'fit-page' }" :aria-pressed="zoom === 'fit-page'" @click="setPagedFit('fitH')">{{ t('reader.fitHeight') }}</button>
              <button type="button" :class="{ active: zoom === 'fit-width' }" :aria-pressed="zoom === 'fit-width'" @click="setPagedFit('fitW')">{{ t('reader.fitWidth') }}</button>
            </div>
          </div>
          <div class="display-row">
            <span>{{ t('reader.pdfZoom') }}</span>
            <div class="zoom-stepper">
              <button type="button" class="icon-btn" :title="t('reader.zoomOut')" :aria-label="t('reader.zoomOut')" @click="zoomStep(-1)">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M5 11h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2z"/></svg>
              </button>
              <output>{{ zoomLabel }}</output>
              <button type="button" class="icon-btn" :title="t('reader.zoomIn')" :aria-label="t('reader.zoomIn')" @click="zoomStep(1)">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 4a1 1 0 0 1 1 1v6h6a1 1 0 1 1 0 2h-6v6a1 1 0 1 1-2 0v-6H5a1 1 0 1 1 0-2h6V5a1 1 0 0 1 1-1z"/></svg>
              </button>
            </div>
          </div>
        </template>
        <button type="button" class="display-action" :class="{ active: autoReading }" @click="phoneAutoRead">
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="m7 5.25 7 4.75-7 4.75z" /></svg>
          <span>{{ autoReading ? t('reader.autoReading') : t('reader.autoRead') }}</span>
          <svg class="display-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M9.3 5.3a1 1 0 0 1 1.4 0l6 6a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4-1.4l5.29-5.3-5.3-5.3a1 1 0 0 1 0-1.4z"/></svg>
        </button>
      </section>
    </template>
  </div>
</template>

<style scoped>
.tts-local-hint {
  margin: 0;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.6;
}
.tts-voice-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 44px;
  padding: 0 var(--space-2) 0 var(--space-3);
  border: 0;
  border-radius: var(--radius);
  background: var(--surface-2);
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-small);
  text-align: start;
  cursor: pointer;
}
.tts-voice-row strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-weight: var(--fw-medium);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tts-voice-row svg { flex: none; color: var(--text-3); }
.paper {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}
.paper:fullscreen,
.paper.is-fullscreen {
  width: 100vw;
  height: 100dvh;
}
.paper.is-fullscreen .paper-header,
.paper.is-fullscreen .side-drawer,
.paper.is-fullscreen .splitter,
.paper.is-fullscreen .pane-right {
  display: none;
}
.paper.is-fullscreen .paper-split {
  background: #17191d;
}
.paper.is-fullscreen .pane-left,
.paper.is-fullscreen .paged-box {
  padding: 20px;
  background: #17191d;
}
.fullscreen-exit,
.fullscreen-toc-toggle {
  position: fixed;
  top: max(18px, var(--lr-safe-top));
  z-index: 92;
  min-width: 42px;
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 11px;
  background: rgba(18, 20, 24, 0.72);
  color: rgba(255, 255, 255, 0.9);
  font-size: 12px;
  font-weight: 560;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.24);
  backdrop-filter: blur(14px) saturate(130%);
  opacity: 0.78;
  transition: opacity 160ms ease, background-color 160ms ease, transform 120ms ease;
}
.fullscreen-exit {
  right: max(18px, var(--lr-safe-right));
}
.fullscreen-toc-toggle {
  left: max(18px, var(--lr-safe-left));
}
.fullscreen-exit:hover,
.fullscreen-exit:focus-visible,
.fullscreen-toc-toggle:hover,
.fullscreen-toc-toggle:focus-visible {
  opacity: 1;
  background: rgba(18, 20, 24, 0.9);
}
.fullscreen-exit:active,
.fullscreen-toc-toggle:active {
  transform: scale(0.97);
}
.fullscreen-exit svg,
.fullscreen-toc-toggle svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.paper.is-fullscreen .side-drawer.fullscreen-toc-drawer {
  display: flex;
}
.presentation-controls {
  position: fixed;
  bottom: max(18px, var(--lr-safe-bottom));
  left: 50%;
  z-index: 91;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 4px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 11px;
  background: rgba(18, 20, 24, 0.68);
  color: rgba(255, 255, 255, 0.86);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
  backdrop-filter: blur(14px);
  transform: translateX(-50%);
  opacity: 0.45;
  transition: opacity 160ms ease;
}
.presentation-controls:hover,
.presentation-controls:focus-within {
  opacity: 1;
}
.presentation-controls button {
  width: 34px;
  height: 30px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font-size: 24px;
  line-height: 1;
}
.presentation-controls button:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}
.presentation-controls button:disabled {
  opacity: 0.28;
}
.presentation-controls span {
  min-width: 68px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.document-dialog { width: 100%; }
.document-dialog dl {
  display: grid;
  grid-template-columns: minmax(88px, 0.34fr) 1fr;
  margin: 0;
  padding: 0;
}
.document-dialog dt,
.document-dialog dd {
  min-width: 0;
  margin: 0;
  padding: 10px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  font-size: 13px;
  line-height: 1.55;
}
.document-dialog dt {
  color: var(--text-3);
}
.document-dialog dd {
  color: var(--text);
  overflow-wrap: anywhere;
}
.document-dialog footer {
  display: flex;
  justify-content: flex-end;
  padding: 16px 0 0;
}
.document-dialog footer .btn { min-height: 44px; }
.paper-header {
  position: relative;
  z-index: 50;
  flex: 0 0 auto;
  padding: var(--lr-safe-top) var(--lr-safe-right) 0 var(--lr-safe-left);
  background: var(--card);
}
.paper-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  min-height: 64px;
  padding: 8px 16px 8px 12px;
  background: var(--card);
}
.paper-document {
  flex: 1 1 320px;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.document-back {
  width: 36px;
  height: 36px;
}
.paper-title {
  flex: 1;
  min-width: 0;
}
.paper-title strong {
  display: block;
  color: var(--text);
  font-size: 14.5px;
  font-weight: 650;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.paper-title span {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.paper-context-actions {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.paper-context-actions::-webkit-scrollbar {
  display: none;
}
.paper-context-actions .context-action {
  flex: 0 0 auto;
  height: 34px;
  padding: 0 12px;
  border-color: transparent;
  background: transparent;
  color: var(--text-2);
  box-shadow: none;
}
.paper-context-actions .context-action:hover,
.paper-context-actions .context-action.btn-active,
.paper-context-actions .context-action.btn-primary {
  border-color: color-mix(in srgb, var(--brand) 16%, transparent);
  background: color-mix(in srgb, var(--brand) 8%, var(--card));
  color: var(--brand);
}
.pdf-view-switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.pdf-view-switch svg {
  flex: 0 0 auto;
}
.change-document {
  flex: 0 0 auto;
  height: 36px;
  margin-left: 6px;
  padding: 0 16px;
  border-color: var(--border);
  background: var(--card);
  color: var(--text-2);
  font-weight: 550;
}
.pdf-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 52px;
  padding: 7px 12px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  background: var(--card);
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.pdf-toolbar::-webkit-scrollbar {
  display: none;
}
.toolbar-group {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.toolbar-layout {
  gap: 6px;
}
.toolbar-page {
  gap: 4px;
}
.toolbar-zoom {
  min-width: 132px;
  justify-content: center;
}
.toolbar-end {
  position: sticky;
  right: 0;
  padding-left: 6px;
  background: var(--card);
  box-shadow: -10px 0 12px var(--card);
}
.toolbar-spacer {
  flex: 1 1 24px;
  min-width: 12px;
}
.toolbar-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 24px;
  margin: 0 3px;
  background: var(--border);
}

/* 藏书 PDF 阅读控制：统一尺寸与选中语言，避免工具条像一排表单按钮。 */
.reader-segment {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
  height: 36px;
  padding: 3px;
  border-radius: 9px;
  background: var(--surface-2);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 4%, transparent);
}
.reader-segment button {
  min-width: 46px;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition: color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease, transform 0.12s ease;
}
.reader-segment button:hover:not(.active) {
  color: var(--text);
  background: color-mix(in srgb, var(--card) 62%, transparent);
}
.reader-segment button.active {
  color: var(--brand);
  background: var(--seg-active);
  box-shadow: 0 1px 3px rgba(24, 52, 110, 0.14);
}
.reader-tool {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  box-shadow: none;
  transition: color 0.18s ease, border-color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease, transform 0.12s ease;
}
.reader-tool svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.reader-tool:hover {
  color: var(--brand);
  border-color: color-mix(in srgb, var(--brand) 25%, transparent);
  background: var(--brand-soft);
}
.reader-tool.active {
  color: var(--brand);
  border-color: rgba(22, 100, 255, 0.18);
  background: var(--brand-light);
  box-shadow: inset 0 0 0 1px rgba(22, 100, 255, 0.04);
}
.reader-segment button:active,
.reader-tool:active {
  transform: translateY(1px);
}
.reader-segment button:focus-visible,
.reader-tool:focus-visible {
  outline: 2px solid rgba(22, 100, 255, 0.55);
  outline-offset: 2px;
}
.page-view-segment button {
  min-width: 36px;
  width: 36px;
  padding: 0;
}
.page-view-segment svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.45;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.reader-more-wrap {
  position: relative;
}
.reader-more-backdrop {
  position: fixed;
  inset: 0;
  z-index: 72;
}
.reader-more-menu {
  position: absolute;
  top: calc(100% + 7px);
  right: 0;
  z-index: 73;
  width: 196px;
  padding: 6px;
  border-radius: 11px;
  box-shadow: 0 14px 38px rgba(29, 33, 41, 0.16);
}
.reader-more-menu button {
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  text-align: left;
  transition: background-color 140ms ease, color 140ms ease;
}
.reader-more-menu .more-check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.reader-more-menu .more-check svg {
  flex-shrink: 0;
  color: var(--brand);
}
.reader-more-menu button:hover,
.reader-more-menu button:focus-visible {
  background: var(--bg);
  color: var(--brand);
}
.paper-pagenum {
  font-size: 12.5px;
  color: var(--text-3);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.page-input {
  width: 54px;
  height: 34px;
  text-align: center;
  font-size: 13px;
  padding: 0 2px;
  font-variant-numeric: tabular-nums;
}
.icon-btn {
  width: 36px;
  height: 36px;
  border: none;
  background: none;
  border-radius: 8px;
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.icon-btn:hover {
  background: var(--bg);
  color: var(--brand);
}
.icon-btn:disabled {
  opacity: 0.35;
}
.icon-active {
  background: var(--brand-light);
  color: var(--brand);
}
.btn-active {
  border-color: var(--brand);
  color: var(--brand);
}
.paper-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  color: var(--text-3);
}
.paper-split {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
}
.pane {
  overflow: auto;
  height: 100%;
}
.pane-left-wrap {
  flex: 1.1;
  min-width: 0;
  position: relative;
  display: flex;
}
/* 块级 + margin:auto 布局: 页面居中且放大溢出时可横向滚动 (flex 居中会裁切左侧) */
.pane-left {
  flex: 1;
  min-width: 0;
  padding: 28px 20px;
  background: var(--surface-2);
  touch-action: pan-x pan-y;
}
.reflow-scroll {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: auto;
  background: var(--reflow-bg);
  color: var(--reflow-fg);
}
.reflow-progress {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 7px 16px;
  color: var(--text-3);
  background: color-mix(in srgb, var(--reflow-bg) 92%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--reflow-fg) 10%, transparent);
  font-size: 12px;
  text-align: center;
  backdrop-filter: blur(8px);
}
.reflow-article {
  box-sizing: border-box;
  width: min(100%, 820px);
  min-height: 100%;
  margin: 0 auto;
  padding: 52px max(28px, var(--reflow-side-pad)) 112px;
  color: var(--reflow-fg);
  font-family: var(--reflow-font-family);
  font-size: var(--reflow-font-size);
}
.reflow-page {
  scroll-margin-top: 28px;
}
.reflow-page + .reflow-page {
  margin-top: 2.8em;
  padding-top: 1.2em;
  border-top: 1px solid color-mix(in srgb, var(--reflow-fg) 10%, transparent);
}
.reflow-page-link {
  display: block;
  margin: 0 auto 1.35em;
  padding: 3px 10px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--reflow-fg) 7%, transparent);
  color: color-mix(in srgb, var(--reflow-fg) 58%, transparent);
  font: 500 11px/1.7 system-ui, sans-serif;
}
.reflow-page-link:hover {
  background: color-mix(in srgb, var(--reflow-link) 12%, transparent);
  color: var(--reflow-link);
}
.reflow-page p {
  margin: 0 0 1em;
  color: inherit;
  font-size: 1em;
  line-height: var(--reflow-line-height);
  text-align: var(--reflow-align);
  text-indent: 2em;
  overflow-wrap: anywhere;
  hyphens: auto;
}
.reflow-heading {
  margin: 1.8em 0 0.9em;
  color: inherit;
  font-size: 1.34em;
  line-height: 1.45;
  text-align: start;
  text-wrap: balance;
}
.reflow-page-link + .reflow-heading {
  margin-top: 0;
}
.reflow-empty {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px;
  color: var(--reflow-fg);
  text-align: center;
}
.reflow-empty span,
.reflow-empty small {
  max-width: 480px;
  color: color-mix(in srgb, var(--reflow-fg) 60%, transparent);
  line-height: 1.7;
}
.paged-box {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: auto;
  display: flex;
  padding: 28px 20px;
  background: var(--surface-2);
  touch-action: pan-x pan-y;
}
.pane-left:is(.is-fit-width, .is-fit-height),
.paged-box:is(.is-fit-width, .is-fit-height),
.paper.is-fullscreen .pane-left:is(.is-fit-width, .is-fit-height),
.paper.is-fullscreen .paged-box:is(.is-fit-width, .is-fit-height) {
  padding: 0;
}
/* 连续滚动: 末页不压在手势条下; 全屏隐藏顶栏后首页不压在状态栏下 (只加纵向留白, 不影响适宽计算) */
.pane-left:is(.is-fit-width, .is-fit-height) {
  padding-bottom: var(--lr-safe-bottom);
}
.paper.is-fullscreen .pane-left:is(.is-fit-width, .is-fit-height) {
  padding-top: var(--lr-safe-top);
  padding-bottom: var(--lr-safe-bottom);
}
.pane-left:is(.is-fit-width, .is-fit-height) .p-holder,
.paged-box:is(.is-fit-width, .is-fit-height) .p-holder,
.pane-left:is(.is-fit-width, .is-fit-height) .p-canvas :deep(canvas),
.paged-box:is(.is-fit-width, .is-fit-height) .p-canvas :deep(canvas) {
  border-radius: 0;
}
.pane-left:is(.is-fit-width, .is-fit-height) .p-holder,
.paged-box:is(.is-fit-width, .is-fit-height) .p-holder {
  box-shadow: none;
}
.paged-box.is-panning,
.pane-left.is-panning {
  cursor: grabbing;
  user-select: none;
}
.paged-box.is-panning .p-holder,
.pane-left.is-panning .p-holder {
  cursor: grabbing;
}
.spread-host {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 16px;
  margin: auto;
}
.scroll-spread-host {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 16px;
  min-width: min-content;
  margin: 0 auto;
}
.scroll-spread-host .p-holder {
  flex: 0 0 auto;
  margin: 0;
}
.spread-host .p-holder {
  margin: 0;
}

/* ---- 顶部阅读控制：缩放档位 / 快捷键 ---- */
.dock-zoom {
  min-width: 72px;
  height: 36px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  white-space: nowrap;
}
.dock-zoom:hover {
  background: var(--bg);
  color: var(--brand);
}
.dock-caret {
  margin-top: -2px;
  font-size: 12px;
  color: var(--text-3);
}
.zoom-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
}
.zoom-menu {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(calc(-50% - 40px));
  z-index: 71;
  display: flex;
  flex-direction: column;
  padding: 6px;
  border-radius: 10px;
  min-width: 96px;
}
.shortcut-trigger {
  font-size: 14px;
  font-weight: 700;
}
.shortcut-menu {
  position: absolute;
  top: 10px;
  left: 50%;
  z-index: 71;
  width: min(430px, calc(100% - 32px));
  max-height: calc(100dvh - 20px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px 14px 12px;
  border-radius: 14px;
  transform: translateX(-50%);
}
.shortcut-head {
  position: sticky;
  top: -10px;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  margin-bottom: 4px;
  background: var(--card);
}
.shortcut-row {
  display: grid;
  grid-template-columns: minmax(178px, auto) 1fr;
  align-items: center;
  gap: 16px;
  min-height: 39px;
  border-top: 1px solid var(--border);
  color: var(--text-2);
  font-size: 13px;
}
.shortcut-keys {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.shortcut-combo {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.shortcut-or {
  color: var(--text-3);
  font-size: 11px;
}
.shortcut-plus {
  color: var(--text-3);
  font-size: 10px;
}
.shortcut-keys kbd {
  min-width: 26px;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 600 11px/1.35 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  text-align: center;
  white-space: nowrap;
}
.zoom-item {
  border: none;
  background: none;
  text-align: left;
  font-size: 13px;
  color: var(--text-2);
  padding: 7px 12px;
  border-radius: 6px;
}
.zoom-item:hover {
  background: var(--bg);
}
.zoom-item.active {
  color: var(--brand);
  font-weight: 600;
}
.reflow-settings {
  position: absolute;
  top: 10px;
  left: 50%;
  z-index: 71;
  width: min(340px, calc(100% - 32px));
  padding: 14px 16px;
  border-radius: 12px;
  transform: translateX(-50%);
}
.reflow-settings label {
  display: grid;
  grid-template-columns: 64px 1fr 34px;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  color: var(--text-2);
  font-size: 12px;
}
.reflow-settings label strong {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.reflow-settings .app-select-trigger {
  grid-column: 2 / 4;
  min-width: 0;
}
.reflow-theme-row {
  display: grid;
  grid-template-columns: 64px repeat(4, 34px);
  align-items: center;
  gap: 10px;
  min-height: 42px;
  color: var(--text-2);
  font-size: 12px;
}
.reflow-theme-row button {
  width: 32px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 7px;
  font: 600 13px/1 serif;
}
.reflow-theme-row button.active {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}

/* ---- 连续滚动页 ---- */
.p-holder {
  position: relative;
  margin: 0 auto 16px;
  background: #fff;
  border: 0;
  box-shadow:
    0 0 0 1px rgba(29, 33, 41, 0.055),
    0 8px 28px rgba(29, 33, 41, 0.11);
  border-radius: 4px;
}
.p-holder:last-child {
  margin-bottom: 0;
}
.p-num {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-3);
  font-size: 12px;
}
.p-canvas {
  position: absolute;
  inset: 0;
  font-size: 0;
}
.p-canvas :deep(canvas) {
  display: block;
  border-radius: 2px;
}
/* PDF 搜索命中层 */
.p-search {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.p-search-rect {
  position: absolute;
  border-radius: 1px;
  background: rgba(255, 214, 0, 0.38);
  box-shadow: inset 0 0 0 1px rgba(190, 145, 0, 0.26);
  mix-blend-mode: multiply;
}
.p-search-rect.active {
  background: rgba(255, 137, 31, 0.62);
  box-shadow: inset 0 0 0 1px rgba(185, 72, 0, 0.58);
}
/* 高亮层: 荧光笔效果, 不拦截事件 (点击命中由 holder 统一处理) */
.p-hl {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.p-hl-rect {
  position: absolute;
  opacity: 0.42;
  mix-blend-mode: multiply;
  border-radius: 1px;
}
/* PDFium 几何选区层 */
.p-sel {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.p-sel-rect {
  position: absolute;
  background: rgba(64, 128, 255, 0.3);
  border-radius: 1px;
  mix-blend-mode: multiply;
}
.p-holder {
  cursor: text;
}

/* 链接层: 引文/外链热区 */
.p-links {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.p-links :deep(.p-link) {
  position: absolute;
  pointer-events: auto;
  cursor: pointer;
  border-radius: 2px;
}
.p-links :deep(.p-link:hover) {
  background: rgba(64, 128, 255, 0.16);
  outline: 1px solid rgba(64, 128, 255, 0.45);
}

/* ---- PDF 页内搜索 ---- */
.pdf-search {
  position: absolute;
  top: 10px;
  right: 12px;
  z-index: 46;
  display: flex;
  align-items: center;
  gap: 4px;
  width: min(500px, calc(100% - 24px));
  min-height: 42px;
  padding: 5px 6px 5px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 78%, transparent);
  border-radius: 11px;
  box-shadow: 0 10px 28px rgba(29, 33, 41, 0.16);
}
.pdf-search-icon {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  color: var(--text-3);
}
.pdf-search-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 4px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font: 13px/1.4 system-ui, sans-serif;
}
.pdf-search-input::-webkit-search-cancel-button {
  display: none;
}
.pdf-search-status {
  min-width: 48px;
  color: var(--text-3);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
.pdf-search button {
  width: 29px;
  height: 29px;
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 16px;
  line-height: 1;
}
.pdf-search button:hover:not(:disabled) {
  background: var(--bg);
  color: var(--brand);
}
.pdf-search button:disabled {
  opacity: 0.3;
}
.pdf-search .pdf-search-option {
  width: 31px;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 650;
}
.pdf-search .pdf-search-whole {
  text-decoration: underline;
}
.pdf-search .pdf-search-option.active {
  background: color-mix(in srgb, var(--brand) 12%, transparent);
  color: var(--brand);
}

/* ---- 稳定侧栏 (目录 / 缩略图 / 标注) ---- */
.side-drawer {
  position: relative;
  z-index: 20;
  flex: 0 0 292px;
  width: 292px;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--card);
  border-right: 1px solid var(--border);
}
.drawer-head {
  flex: 0 0 49px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
.drawer-tabs {
  align-self: stretch;
  display: flex;
  align-items: stretch;
  gap: 14px;
}
.drawer-tabs button {
  position: relative;
  min-width: 44px;
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 13px;
}
.drawer-tabs button::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: transparent;
}
.drawer-tabs button:hover,
.drawer-tabs button.active {
  color: var(--brand);
}
.drawer-tabs button.active::after {
  background: var(--brand);
}
.drawer-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 8px 14px;
}
.drawer-count {
  margin: 2px 7px 8px;
  color: var(--text-3);
  font-size: 11.5px;
}
.drawer-empty {
  font-size: 12.5px;
  color: var(--text-3);
  text-align: center;
  padding: 24px 10px;
  line-height: 1.7;
}
.thumbnail-drawer {
  padding: 14px 12px 28px;
  scroll-behavior: smooth;
  overscroll-behavior: contain;
}
.thumbnail-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px 8px 9px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}
.thumbnail-item + .thumbnail-item {
  margin-top: 4px;
}
.thumbnail-item:hover {
  background: color-mix(in srgb, var(--brand) 6%, var(--bg));
  color: var(--text-2);
}
.thumbnail-item.active {
  border-color: color-mix(in srgb, var(--brand) 24%, transparent);
  background: color-mix(in srgb, var(--brand) 10%, var(--card));
  color: var(--brand);
}
.thumbnail-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--brand) 62%, white);
  outline-offset: -2px;
}
.thumbnail-sheet {
  position: relative;
  display: block;
  max-width: 100%;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--border) 84%, #9aa6b5);
  border-radius: 2px;
  background: #fff;
  box-shadow: 0 2px 7px rgba(34, 45, 61, 0.12);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.thumbnail-item.active .thumbnail-sheet {
  border-color: color-mix(in srgb, var(--brand) 82%, white);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 16%, transparent), 0 3px 10px rgba(34, 45, 61, 0.14);
}
.thumbnail-skeleton,
.thumbnail-canvas {
  position: absolute;
  inset: 0;
  display: block;
}
.thumbnail-skeleton {
  background:
    linear-gradient(90deg, transparent 25%, var(--skeleton-shine) 50%, transparent 75%),
    var(--skeleton);
  background-size: 220% 100%, 100% 100%;
  animation: thumbnail-shimmer 1.35s ease-in-out infinite;
}
.thumbnail-ready .thumbnail-skeleton {
  display: none;
}
.thumbnail-canvas canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.thumbnail-failed .thumbnail-skeleton {
  animation: none;
  background: repeating-linear-gradient(135deg, var(--skeleton), var(--skeleton) 8px, var(--surface-3) 8px, var(--surface-3) 16px);
}
.thumbnail-number {
  min-width: 28px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  text-align: center;
}
.thumbnail-item.active .thumbnail-number {
  background: color-mix(in srgb, var(--brand) 12%, transparent);
  font-weight: 600;
}
@keyframes thumbnail-shimmer {
  from { background-position: 130% 0, 0 0; }
  to { background-position: -130% 0, 0 0; }
}
.anno-item {
  display: flex;
  gap: 8px;
  padding: 8px;
  border-radius: 8px;
  cursor: pointer;
}
.anno-act {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  color: var(--text-3);
}
.anno-act:hover {
  color: var(--brand);
}
.anno-foot {
  flex-wrap: wrap;
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border);
}
.anno-copy-all {
  flex: 1;
}
.anno-item:hover {
  background: var(--bg);
}
.anno-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  margin-top: 4px;
  flex-shrink: 0;
}
.anno-main {
  min-width: 0;
  flex: 1;
}
.anno-text {
  font-size: 12.5px;
  color: var(--text-2);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.anno-note {
  font-size: 12px;
  color: var(--text);
  background: var(--bg);
  border-radius: 6px;
  padding: 5px 8px;
  margin-top: 5px;
  line-height: 1.55;
}
.anno-page {
  font-size: 11px;
  color: var(--text-3);
}
.anno-del {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  opacity: 0;
  align-self: flex-start;
}
.anno-item:hover .anno-del {
  opacity: 1;
}

/* ---- 划词浮条 ---- */
.sel-bar {
  position: fixed;
  z-index: 70;
  display: flex;
  align-items: center;
  gap: 3px;
  max-width: calc(100vw - 24px);
  min-height: 46px;
  padding: 6px;
  overflow-x: auto;
  border: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  border-radius: 15px;
  background: color-mix(in srgb, var(--card) 92%, transparent);
  box-shadow:
    0 18px 48px rgba(31, 42, 68, 0.15),
    0 3px 10px rgba(31, 42, 68, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(18px) saturate(145%);
  -webkit-backdrop-filter: blur(18px) saturate(145%);
  transform: translateX(-50%);
  animation: sel-bar-in 180ms cubic-bezier(0.22, 1, 0.36, 1);
  scrollbar-width: none;
}
.sel-bar::-webkit-scrollbar {
  display: none;
}
@keyframes sel-bar-in {
  from {
    opacity: 0;
    transform: translate(-50%, 5px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0) scale(1);
  }
}
.sel-colors {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
.sel-color {
  width: 31px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: transparent;
  transition: background 150ms ease, transform 150ms ease;
}
.sel-color:hover {
  background: color-mix(in srgb, var(--text) 6%, transparent);
  transform: translateY(-1px);
}
.sel-color:active {
  transform: translateY(0) scale(0.95);
}
.sel-color-dot {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.96);
  border-radius: 50%;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--text-3) 34%, transparent);
  transition: transform 150ms ease, box-shadow 150ms ease;
}
.sel-color:hover .sel-color-dot {
  transform: scale(1.08);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-3) 28%, transparent);
}
.sel-sep {
  width: 1px;
  height: 20px;
  margin: 0 3px;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--border) 82%, transparent);
}
.sel-act {
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 0 9px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition: background 150ms ease, color 150ms ease, transform 150ms ease;
}
.sel-act svg,
.sel-close svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sel-act:hover {
  background: color-mix(in srgb, var(--text) 6%, transparent);
  color: var(--text);
}
.sel-act:active,
.sel-close:active {
  transform: scale(0.96);
}
.sel-act-ai {
  background: color-mix(in srgb, var(--brand) 8%, transparent);
  color: var(--brand);
}
.sel-act-ai:hover {
  background: color-mix(in srgb, var(--brand) 14%, transparent);
  color: var(--brand-hover);
}
.sel-close {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-3);
  transition: background 150ms ease, color 150ms ease, transform 150ms ease;
}
.sel-close:hover {
  background: color-mix(in srgb, var(--text) 6%, transparent);
  color: var(--text);
}
.sel-color:focus-visible,
.sel-act:focus-visible,
.sel-close:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--brand) 72%, white);
  outline-offset: 1px;
}
@media (prefers-reduced-motion: reduce) {
  .sel-bar {
    animation: none;
  }
}

/* ---- 划词翻译浮卡 ---- */
.sel-tr {
  position: fixed;
  z-index: 71;
  width: min(400px, calc(100vw - 32px));
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 46dvh;
}
.sel-tr-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.sel-tr-src {
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.5;
  max-height: 60px;
  overflow: auto;
  background: var(--bg);
  border-radius: 6px;
  padding: 6px 8px;
  flex-shrink: 0;
}
.sel-tr-out {
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--text);
  overflow: auto;
  white-space: pre-wrap;
}
.sel-tr-out.chat-md {
  white-space: normal;
}
.sel-tr-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  font-size: var(--fs-small);
  color: var(--danger);
}
.sel-tr-error-detail {
  color: var(--text-2);
  overflow-wrap: anywhere;
}
.sel-tr-error .btn {
  min-height: 44px;
}

/* ---- 想法编辑浮层 ---- */
.anno-pop {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.anno-pop .btn { min-height: 44px; }
.anno-pop .quote {
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.5;
  max-height: 54px;
  overflow: auto;
  border-left: 3px solid var(--border);
  padding-left: 8px;
}
.note-input {
  width: 100%;
  resize: vertical;
  font-size: 13px;
  line-height: 1.6;
  padding: 8px;
  height: auto;
}
.pop-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

/* ---- 听书 / 自动翻页控制条 (悬浮于底部工具条上方) ---- */
.tts-panel {
  max-height: 75%;
  overflow-y: auto;
  position: fixed;
  bottom: 72px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 45;
  width: min(400px, calc(100% - 40px));
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-radius: 12px;
}
.tts-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.tts-row label {
  font-size: 13px;
  color: var(--text-2);
  width: 32px;
  flex-shrink: 0;
}
.tts-row input[type='range'] {
  flex: 1;
  accent-color: var(--brand);
}
.tts-row .input {
  flex: 1;
  height: 30px;
}
/* 语速: 标签与当前值对齐滑轨那一行, 不跟着下面的档位名一起居中 */
.tts-rate-row {
  align-items: flex-start;
}
.tts-rate-row label,
.tts-rate-row .tts-value {
  line-height: 22px;
}
.tts-value {
  font-size: 12px;
  color: var(--text-3);
  width: 36px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.seg {
  display: flex;
  flex: 1;
  min-width: 0;
  padding: 3px;
  border: 0;
  border-radius: var(--radius);
  background: var(--surface-2);
}
.seg button {
  flex: 1;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
}
.seg button.active {
  background: var(--seg-active);
  color: var(--brand);
  font-weight: 500;
  box-shadow: var(--shadow-sm);
}
.auto-panel {
  position: fixed;
  bottom: 72px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 45;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(29, 33, 41, 0.08);
  box-shadow: 0 8px 26px rgba(22, 100, 255, 0.12), 0 2px 8px rgba(29, 33, 41, 0.08);
  backdrop-filter: blur(14px);
}
.auto-panel label {
  font-size: 13px;
  color: var(--text-2);
}
.auto-panel input[type='range'] {
  width: 160px;
  accent-color: var(--brand);
}
.auto-speed-slider {
  flex: 0 1 260px;
  min-width: 200px;
  padding-top: 6px;
}
.auto-collapse {
  background: var(--bg);
}
.auto-collapse:hover {
  background: var(--brand-light);
}
.auto-float-enter-active,
.auto-float-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.auto-float-enter-from,
.auto-float-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}

/* ---- 返回原位 ---- */
.back-pill {
  position: fixed;
  left: 20px;
  bottom: 20px;
  z-index: 40;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 7px 14px;
  font-size: 12.5px;
  color: var(--text-2);
}
.back-pill:hover {
  color: var(--brand);
  border-color: var(--brand);
}

/* ---- 分栏拖拽把手 ---- */
.splitter {
  width: 6px;
  margin: 0 -3px 0 0;
  cursor: col-resize;
  flex-shrink: 0;
  position: relative;
  z-index: 12;
  touch-action: none;
}
.splitter:hover,
.splitter:active {
  background: var(--brand-light);
}

.pane-right {
  min-width: 0;
  height: 100%;
  border-left: 1px solid var(--border);
  background: var(--card);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.rt-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
}
.chat-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-2);
  padding: 10px 16px 6px;
}
.ai-top {
  padding: 0 0 4px;
}

.pt-setup {
  font-size: 13px;
  color: var(--text-2);
  line-height: 1.8;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
  padding-top: 20px;
}
.pt-head {
  display: flex;
  align-items: center;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 10px;
  gap: 10px;
}
.pt-head > span:first-child {
  flex: 1;
}
.pm-switch {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}
.pm-switch button {
  border: none;
  background: none;
  font-size: 12px;
  font-weight: 400;
  padding: 3px 10px;
  color: var(--text-3);
}
.pm-switch button.active {
  background: var(--brand);
  color: #fff;
}
.pt-busy {
  font-size: 12px;
  font-weight: 400;
  color: var(--brand);
}
.pt-act {
  border: none;
  background: none;
  color: var(--brand);
  font-size: 12px;
  font-weight: 400;
  padding: 2px 4px;
}
.pt-act:disabled {
  opacity: 0.4;
}
.pt-errdetail {
  display: block;
  margin-top: 6px;
  font-size: 11px;
  color: var(--danger, #d54941);
  word-break: break-all;
}
.pt-empty {
  font-size: 13px;
  color: var(--text-3);
  padding: 16px 0;
  text-align: center;
}
.pt-start {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
  color: var(--text-3);
  background: var(--bg);
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
}
/* 版式对照: 连续滚动 */
.rt-translate {
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.rt-translate .pt-head {
  padding: 10px 16px 8px;
  margin: 0;
  flex-shrink: 0;
}
.rt-translate .pt-empty {
  flex-shrink: 0;
}
.pt-page {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-3);
  white-space: nowrap;
}
.mp-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--surface-2);
  padding: 12px;
  border-top: 1px solid var(--border);
}
.mp-holder {
  position: relative;
  margin: 0 auto 12px;
  background: #fff;
  border: 1px solid rgba(29, 33, 41, 0.08);
  box-shadow: 0 2px 10px rgba(29, 33, 41, 0.06);
  border-radius: 3px;
}
.mp-holder:last-child {
  margin-bottom: 0;
}
.mp-canvas {
  position: absolute;
  inset: 0;
  font-size: 0;
}
.cards-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 16px 12px;
}
.pm-block {
  position: absolute;
  background: #fff;
  color: #16181c;
  overflow: hidden;
  line-height: 1.34;
  cursor: pointer;
  user-select: text;
  -webkit-user-select: text;
  text-align: justify;
  word-break: break-word;
}
.pm-block:hover {
  outline: 1px dashed rgba(64, 128, 255, 0.55);
}
.pm-block.pm-original {
  background: #eef4ff;
  color: #333;
}
.pt-card {
  border-bottom: 1px solid var(--border);
  padding: 10px 2px;
}
.pt-zh {
  font-size: 14px;
  line-height: 1.9;
  color: var(--text);
  white-space: pre-wrap;
}
.pt-pending {
  color: var(--text-3);
  font-size: 12px;
}
.pt-toggle {
  border: none;
  background: none;
  color: var(--brand);
  font-size: 12px;
  padding: 4px 0 0;
}
.pt-en {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-3);
  background: var(--bg);
  border-radius: 6px;
  padding: 8px 10px;
}
/* BabelDOC 面板 */
.bd-mask {
  position: fixed;
  inset: 0;
  background: rgba(20, 24, 32, 0.4);
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
}
.bd-panel {
  width: 720px;
  max-width: calc(100vw - 48px);
  max-height: calc(100dvh - 48px);
  overflow-y: auto;
  background: var(--card);
  border-radius: 12px;
  padding: 20px 22px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);
}
.bd-panel h3 {
  margin: 0 0 4px;
  font-size: 15px;
}
.bd-sub {
  font-size: 12px;
  color: var(--text-3);
  margin: 0 0 14px;
  line-height: 1.6;
}
.bd-line {
  font-size: 13px;
  color: var(--text-2);
  word-break: break-all;
}
.bd-ok {
  font-size: 13px;
  color: var(--success, #23a55a);
}
.bd-warn {
  font-size: 12.5px;
  color: var(--danger, #d54941);
  line-height: 1.6;
  word-break: break-all;
}
.bd-hint {
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.6;
}
.bd-cmd {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--bg);
  border-radius: 8px;
  padding: 8px 10px;
  margin: 10px 0;
}
.bd-cmd code {
  flex: 1;
  font-size: 12.5px;
}
.bd-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-2);
  margin: 12px 0 6px;
}
.bd-field .input {
  flex: 1;
  height: 30px;
}
.bd-context {
  margin: 12px 0;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg) 72%, transparent);
}
.bd-context-head,
.bd-context-head > div,
.bd-context-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bd-context-head {
  justify-content: space-between;
  font-size: 13px;
}
.bd-context-source,
.bd-approved {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
}
.bd-context-source {
  color: var(--text-3);
  background: var(--card);
}
.bd-approved {
  color: var(--success, #238653);
  background: color-mix(in srgb, var(--success, #238653) 10%, transparent);
}
.bd-context-tools {
  justify-content: flex-end;
  margin: 6px 0;
}
.bd-context-generate {
  margin-top: 10px;
}
.bd-context-field {
  display: grid;
  gap: 6px;
  margin-top: 10px;
  font-size: 12px;
  color: var(--text-2);
}
.bd-context-field textarea.input {
  width: 100%;
  height: auto;
  min-height: 82px;
  padding: 9px 10px;
  resize: vertical;
  line-height: 1.55;
  font-family: inherit;
}
.bd-context-review {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  column-gap: 12px;
}
.bd-context-review > .bd-hint {
  grid-column: 1 / -1;
  margin-bottom: 0;
}
.bd-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 14px;
  flex-wrap: wrap;
}
@media (max-width: 1180px) {
  .paper-bar {
    gap: 10px;
  }
  .paper-context-actions .context-action {
    padding: 0 9px;
  }
  .reader-segment button {
    min-width: 42px;
    padding-inline: 7px;
  }
  .reader-tool {
    padding-inline: 8px;
  }
}

@media (max-width: 860px) {
  .bd-context-review {
    grid-template-columns: 1fr;
  }
  .paper-bar {
    min-height: 58px;
    padding-right: 10px;
  }
  .paper-document {
    flex-basis: 210px;
  }
  .paper-context-actions {
    max-width: 58%;
  }
  .paper-context-actions .context-action {
    height: 32px;
    padding-inline: 8px;
  }
  .change-document {
    height: 34px;
    margin-left: 2px;
    padding-inline: 12px;
  }
  .pdf-toolbar {
    min-height: 50px;
    padding: 6px 8px;
  }
  .paper-split {
    flex-direction: row;
  }
  .pane-right {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 35;
    width: min(440px, 84vw) !important;
    height: auto;
    border-left: 1px solid var(--border);
    border-top: 0;
    box-shadow: -10px 0 28px rgba(29, 33, 41, 0.12);
  }
  .side-drawer {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 36;
    flex-basis: auto;
    width: min(292px, calc(100vw - 48px));
    height: auto;
    box-shadow: 10px 0 28px rgba(29, 33, 41, 0.12);
  }
  .shortcut-row {
    grid-template-columns: 1fr;
    gap: 4px;
    padding: 8px 0;
  }
}

@media (max-width: 720px) {
  /* 手机: 打印 / 幻灯片 / 快捷键 / 双页视图用不上, 换文档与返回重复 */
  .no-phone,
  .change-document,
  .toolbar-sep {
    display: none;
  }
  .paper-bar {
    min-height: 52px;
    gap: 6px;
    padding: 4px 8px 4px 4px;
  }
  .document-back {
    width: 40px;
    height: 40px;
  }
  .paper-title strong {
    font-size: 15px;
  }
  .pdf-toolbar {
    gap: 4px;
    min-height: 48px;
    padding: 4px 6px;
    /* 工具条可横向滑动: 右缘渐隐提示后面还有 */
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
  }
  .pdf-toolbar .icon-btn {
    width: 38px;
    height: 38px;
  }
  .toolbar-zoom {
    min-width: 0;
  }
  .fullscreen-exit,
  .fullscreen-toc-toggle {
    width: 42px;
    min-width: 42px;
    padding: 0;
  }
  .fullscreen-exit span,
  .fullscreen-toc-toggle span {
    display: none;
  }
  .document-dialog dl {
    grid-template-columns: 96px 1fr;
    padding-inline: 16px;
  }
  .paper-title span {
    display: none;
  }
  .paper-context-actions {
    max-width: 64%;
  }
  .context-action {
    font-size: 12px;
  }
  .toolbar-end {
    position: static;
    padding-left: 0;
    box-shadow: none;
  }

  /* ---- 手机阅读: 与重排书阅读器一致的沉浸式顶栏 / 底栏 + 底部抽屉 ---- */
  .paper.is-phone {
    --phone-footer-h: calc(102px + var(--lr-safe-bottom));
    position: relative;
    overflow: hidden;
    background: var(--surface-2);
  }
  .paper.is-phone .paper-header {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    border-bottom: 1px solid var(--border);
    transition: transform var(--dur-slow) var(--ease), opacity var(--dur-slow) var(--ease);
  }
  .paper.is-phone .paper-header.phone-hidden {
    transform: translateY(-100%);
    opacity: 0;
    pointer-events: none;
  }
  .paper.is-phone .paper-bar {
    gap: 4px;
    padding: 6px max(6px, var(--lr-safe-right)) 6px max(4px, var(--lr-safe-left));
  }
  .paper.is-phone .paper-document {
    flex: 1 1 auto;
    min-width: 0;
    gap: 2px;
  }
  .paper.is-phone .paper-title strong {
    font-weight: 600;
  }
  .phone-top-actions {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .paper.is-phone .icon-btn {
    width: 40px;
    height: 40px;
    border-radius: 10px;
  }
  .paper.is-phone .icon-btn:hover {
    background: none;
  }
  .paper.is-phone .icon-btn:active {
    background: var(--surface-2);
  }
  .paper.is-phone .icon-btn.icon-active {
    color: var(--brand);
  }
  .paper.is-phone .reader-more-menu {
    width: 208px;
  }
  .paper.is-phone .reader-more-menu button {
    min-height: 44px;
    font-size: 14px;
  }
  /* 工具栏收起后正文占满全屏; 只让开系统状态栏 / 手势条 */
  .paper.is-phone .paper-split {
    padding: var(--lr-safe-top) 0 var(--lr-safe-bottom);
    background: var(--surface-2);
  }
  .paper.is-phone .pane-left:is(.is-fit-width, .is-fit-height) {
    padding-bottom: 0;
  }
  .paper.is-phone .pdf-search {
    top: 8px;
    left: 8px;
    right: 8px;
    width: auto;
    transition: top var(--dur-slow) var(--ease);
  }
  .paper.is-phone.phone-bars .pdf-search {
    top: 60px;
  }
  .paper.is-phone .pdf-search-input {
    font-size: 16px;
  }
  .paper.is-phone .back-pill {
    left: 12px;
    bottom: calc(16px + var(--lr-safe-bottom));
  }
  .paper.is-phone.phone-bars .back-pill {
    bottom: calc(var(--phone-footer-h) + 10px);
  }
  .paper.is-phone .auto-panel {
    left: 12px;
    right: 12px;
    bottom: calc(16px + var(--lr-safe-bottom));
    transform: none;
    flex-wrap: wrap;
    z-index: 52;
  }
  .paper.is-phone.phone-bars .auto-panel {
    bottom: calc(var(--phone-footer-h) + 10px);
  }
  .paper.is-phone .auto-panel .auto-speed-slider {
    flex: 1 1 160px;
    min-width: 0;
  }
  .paper.is-phone .auto-float-enter-from,
  .paper.is-phone .auto-float-leave-to {
    transform: translateY(8px);
  }
  /* 翻译 / AI 侧栏在手机上占满全屏, 盖住工具栏 */
  .paper.is-phone .pane-right {
    z-index: 60;
    width: 100% !important;
    padding-top: var(--lr-safe-top);
    padding-bottom: var(--lr-safe-bottom);
    border-left: 0;
  }

  .phone-footer {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 50;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px max(8px, var(--lr-safe-right)) calc(2px + var(--lr-safe-bottom)) max(8px, var(--lr-safe-left));
    background: var(--card);
    border-top: 1px solid var(--border);
    color: var(--text);
    transition: transform var(--dur-slow) var(--ease), opacity var(--dur-slow) var(--ease);
  }
  .phone-footer.hidden {
    transform: translateY(100%);
    opacity: 0;
    pointer-events: none;
  }
  .phone-menu-fab {
    position: absolute;
    right: max(12px, var(--lr-safe-right));
    bottom: calc(16px + var(--lr-safe-bottom));
    z-index: 51;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 13px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: color-mix(in srgb, var(--card) 92%, transparent);
    box-shadow: var(--shadow-md);
    color: var(--text);
    font-size: 13px;
  }
  .phone-progress {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .phone-progress .icon-btn {
    flex-shrink: 0;
    color: var(--text-2);
  }
  .phone-progress .icon-btn:disabled {
    opacity: 0.35;
  }
  .phone-slider-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .phone-slider {
    width: 100%;
    accent-color: var(--brand);
  }
  /* 拖动进度条时的落点预览: 章节 + 页码 */
  .phone-slide-bubble {
    position: absolute;
    bottom: calc(100% + 12px);
    transform: translateX(-50%);
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    max-width: 220px;
    padding: 7px 12px;
    border-radius: var(--radius-lg);
    background: var(--card);
    box-shadow: var(--shadow-lg);
    color: var(--text-2);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    pointer-events: none;
  }
  .phone-slide-bubble strong {
    max-width: 196px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
  }
  .phone-page-label {
    flex-shrink: 0;
    display: inline-flex;
    align-items: baseline;
    justify-content: flex-end;
    gap: 1px;
    min-width: 56px;
    height: 40px;
    padding: 0 6px;
    border: none;
    border-radius: var(--radius-pill);
    background: none;
    color: var(--text-3);
    font-size: 12px;
    line-height: 40px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .phone-page-label b {
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
  }
  .phone-page-label.active,
  .phone-page-label.active b {
    background: var(--brand-soft);
    color: var(--brand);
  }
  .phone-dock {
    display: flex;
  }
  .phone-dock button {
    flex: 1;
    min-width: 0;
    height: 54px;
    border: none;
    border-radius: 10px;
    background: none;
    color: var(--text-2);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: 11px;
  }
  .phone-dock button:active {
    background: var(--surface-2);
  }
  .phone-dock button.active {
    color: var(--brand);
  }

  .phone-scrim {
    position: absolute;
    inset: 0;
    z-index: 55;
    background: var(--overlay);
    animation: phone-scrim-in var(--dur) var(--ease);
  }
  .phone-jump {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: calc(var(--phone-footer-h) + 8px);
    z-index: 56;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-lg);
  }
  .phone-jump .input {
    flex: 1;
    min-width: 0;
    height: 40px;
    /* 16px 以下 iOS 会在聚焦时放大页面 */
    font-size: 16px;
  }
  .phone-jump-total {
    color: var(--text-3);
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }

  /* 底部抽屉: 目录 / 缩略图 / 笔记 (共用侧栏), 听书, 显示 */
  .paper.is-phone .side-drawer,
  .paper.is-phone .tts-panel,
  .phone-sheet {
    position: absolute;
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 60;
    width: auto;
    transform: none;
    border: none;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    box-shadow: var(--shadow-lg);
    animation: phone-sheet-up var(--dur-slow) var(--ease);
  }
  .paper.is-phone .side-drawer {
    height: 72%;
    padding: 14px max(4px, var(--lr-safe-right)) var(--lr-safe-bottom) max(4px, var(--lr-safe-left));
  }
  .paper.is-phone .drawer-head {
    border-bottom-color: transparent;
  }
  .paper.is-phone .drawer-tabs {
    flex: 1;
    gap: 4px;
    margin-right: 8px;
    padding: 3px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
  }
  .paper.is-phone .drawer-tabs button {
    flex: 1;
    border-radius: var(--radius-pill);
    color: var(--text-2);
    font-size: 14px;
  }
  .paper.is-phone .drawer-tabs button.active {
    background: var(--seg-active);
    color: var(--brand);
    font-weight: 600;
    box-shadow: var(--shadow-sm);
  }
  .paper.is-phone .drawer-tabs button::after {
    display: none;
  }
  .paper.is-phone .thumbnail-drawer {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    align-content: start;
    gap: 12px;
  }
  .paper.is-phone .tts-panel {
    position: absolute;
    max-height: 78%;
    overflow-y: auto;
    gap: 16px;
    padding: 22px max(16px, var(--lr-safe-right)) calc(16px + var(--lr-safe-bottom)) max(16px, var(--lr-safe-left));
  }
  .paper.is-phone .tts-close {
    margin-left: auto;
  }
  .paper.is-phone .tts-row label {
    width: 40px;
  }
  /* 语速档位标签较密: 滑杆独占一行 */
  .paper.is-phone .tts-rate-row {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  .paper.is-phone .tts-rate-row label {
    flex: 1;
  }
  .paper.is-phone .tts-rate-row .tts-value {
    order: 1;
  }
  .paper.is-phone .tts-rate-row > :not(label, .tts-value) {
    order: 2;
    flex: 1 1 100%;
  }
  .paper.is-phone .seg button {
    height: 36px;
    font-size: 13px;
  }
  .phone-sheet {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 22px max(16px, var(--lr-safe-right)) calc(14px + var(--lr-safe-bottom)) max(16px, var(--lr-safe-left));
  }
  .phone-sheet h3 {
    margin: 0 0 4px;
    color: var(--text);
    font-size: var(--fs-title);
    font-weight: 600;
  }
  /* 抽屉顶部的拖拽指示条 */
  .paper.is-phone .side-drawer::before,
  .paper.is-phone .tts-panel::before,
  .phone-sheet::before {
    content: '';
    position: absolute;
    top: 7px;
    left: 50%;
    width: 36px;
    height: 4px;
    margin-left: -18px;
    border-radius: 2px;
    background: var(--border-strong);
  }
  .display-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 52px;
    color: var(--text-2);
    font-size: 14px;
  }
  .display-row > span {
    flex-shrink: 0;
  }
  .display-row .seg {
    flex: 0 1 220px;
    min-width: 0;
    border-radius: 9px;
  }
  .zoom-stepper {
    flex: 0 1 220px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: 9px;
  }
  .zoom-stepper .icon-btn {
    width: 40px;
    height: 34px;
    border-radius: 7px;
  }
  .zoom-stepper output {
    color: var(--text);
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .display-action {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    margin-top: 4px;
    padding: 0 2px;
    border: none;
    border-top: 1px solid var(--border);
    background: none;
    color: var(--text);
    font-size: 14px;
    text-align: left;
  }
  .display-action > span {
    flex: 1;
  }
  .display-action.active {
    color: var(--brand);
  }
  .display-chevron {
    color: var(--text-3);
  }
}
@keyframes phone-sheet-up {
  from {
    transform: translateY(40px);
    opacity: 0;
  }
  to {
    transform: none;
    opacity: 1;
  }
}
@keyframes phone-scrim-in {
  from {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .paper.is-phone .paper-header,
  .phone-footer,
  .phone-scrim,
  .phone-sheet,
  .paper.is-phone .side-drawer,
  .paper.is-phone .tts-panel {
    transition: none;
    animation: none;
  }
}
@media (pointer: coarse) {
  .icon-btn, .reader-tool, .dock-zoom, .reader-segment button,
  .seg button, .page-input, .tts-row .input, .pdf-search-input,
  .pdf-search button {
    min-height: 44px;
    min-width: 44px;
  }
}
@media (pointer: coarse) and (max-width: 600px) {
  /* Keep the query readable while giving every search action its own touch area. */
  .pdf-search { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .pdf-search-icon { grid-column: 1; grid-row: 1; z-index: 1; pointer-events: none; }
  .pdf-search-input { grid-column: 1 / 5; grid-row: 1; width: 100%; padding-left: 24px; }
  .pdf-search button { width: 100%; grid-row: 2; }
  .pdf-search .pdf-search-option { width: 100%; }
  .pdf-search-status { grid-column: 3; grid-row: 2; min-width: 0; text-align: center; }
  .pdf-search button:last-child { grid-column: 5; grid-row: 1; }
}
</style>
