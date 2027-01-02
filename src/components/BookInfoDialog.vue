<script setup lang="ts">
/**
 * 书籍信息 (书卡右键 / 「⋯」→ 书籍信息, 桌面与 App 共用).
 * 书目里现成的字段立即显示; 文件大小、字数、目录、出版信息异步补上 (原生优先, 结果缓存在本机).
 */
import { textLang } from '../i18n/locale.ts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppModal from './AppModal.vue'
import BookCoverEditor from './BookCoverEditor.vue'
import BookTranslationsRow from './BookTranslationsRow.vue'
import { logged } from '../services/featureLog'
import { t } from '../i18n'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { getStorage, type AnnotationRec } from '../storage'
import { formatLabelOf } from '../services/plainText'
import { formatReadingTime } from '../composables/useReadingTimer'
import { shortAuthor } from '../services/displayTitle'
import { loadDaily, onReadingLogChange, readingWasCleared } from '../services/readingLog'
import { readingRestartOf } from '../services/readingRestart'
import { bookReadingSummary } from '../services/readingStats'
import { bookFileSize, cachedBookStats, confirmClearReading, loadBookStats, type StatsState } from '../services/bookInfo'
import { countKind, estimateSecondsLeft, formatBytes, formatCount, formatPublished, type BookTextStats } from '../services/bookInfoCore'
import { doubanSearchUrl } from '../services/booklists'
import { openDownload } from '../services/updater'

const props = defineProps<{ bookId: string }>()
const emit = defineEmits<{ close: []; author: [value: string] }>()

const library = useLibrary()
const settings = useSettings()
const book = computed(() => library.books.find(b => b.id === props.bookId))
const lang = computed(() => (textLang(settings.language)))
const locale = computed(() => (lang.value === 'en' ? 'en-US' : 'zh-CN'))

const size = ref<number>()
const stats = ref<BookTextStats>()
const statsState = ref<StatsState['status'] | 'loading'>('loading')
const reading = ref({ seconds: 0, days: 0 })
/** 删过阅读记录: 本机记得删除时的进度就从那里算起, 否则 (别的设备删的) 不按本人速度估算 */
const restartFrom = ref<number | null | undefined>(readingRestartOf(props.bookId))
const annotations = ref<AnnotationRec[]>()
const editing = ref(false)
const saving = ref(false)
const saveFailed = ref(false)
const info = ref<HTMLElement>()
const draft = ref({ title: '', author: '', isbn: '', publisher: '', publishedAt: '', tags: '', doubanRating: '' })

function beginEdit() {
  const b = book.value
  if (!b) return
  draft.value = { title: b.title, author: b.author, isbn: b.isbn ?? '', publisher: b.publisher ?? '', publishedAt: b.publishedAt ?? '', tags: b.tags.join(', '), doubanRating: b.doubanRating == null ? '' : String(b.doubanRating) }
  saveFailed.value = false
  editing.value = true
}
async function saveMetadata() {
  const b = book.value
  const title = draft.value.title.trim()
  if (!b || !title || saving.value) return
  saveFailed.value = false
  saving.value = true
  try {
    const rawRating = String(draft.value.doubanRating ?? '').trim()
    const parsedRating = rawRating ? Number(rawRating) : undefined
    const doubanRating = parsedRating != null && Number.isFinite(parsedRating)
      ? Math.min(10, Math.max(0, Math.round(parsedRating * 10) / 10))
      : undefined
    await logged('library', 'metadata', { renamed: title !== b.title }, () => library.updateBook(b.id, {
      title, author: draft.value.author.trim(), isbn: draft.value.isbn.trim() || undefined,
      publisher: draft.value.publisher.trim() || undefined, publishedAt: draft.value.publishedAt.trim() || undefined,
      tags: [...new Set(draft.value.tags.split(/[,，]/).map(v => v.trim()).filter(Boolean))], doubanRating, metadataUpdatedAt: Date.now(),
    }))
    finishEdit()
  } catch {
    saveFailed.value = true
  } finally { saving.value = false }
}
function finishEdit() {
  editing.value = false
  info.value?.scrollIntoView({ block: 'start' })
}
function openDouban() {
  const b = book.value
  if (!b) return
  void openDownload(doubanSearchUrl(b.title, b.author)).catch(() => {})
}

async function loadReading() {
  try {
    reading.value = bookReadingSummary(await loadDaily(), `id:${props.bookId}`)
  } catch {
    reading.value = { seconds: 0, days: 0 }
  }
}

let stopLog: (() => void) | undefined
onMounted(async () => {
  const b = book.value
  if (!b) return
  void loadReading()
  if (restartFrom.value === undefined) void readingWasCleared(b.id).then(cleared => { if (cleared) restartFrom.value = null })
  stopLog = onReadingLogChange(() => void loadReading())
  void getStorage().then(s => s.listAnnotations(b.id)).then(list => { annotations.value = list }).catch(() => { annotations.value = [] })
  size.value = await bookFileSize(b)
  const hit = cachedBookStats(b, size.value)
  if (hit) {
    stats.value = hit
    statsState.value = 'ready'
    return
  }
  const res = await loadBookStats(b)
  statsState.value = res.status
  if (res.status === 'ready') {
    stats.value = res.stats
    size.value ??= res.size
  }
})
onBeforeUnmount(() => stopLog?.())

const totalSeconds = computed(() => Math.max(book.value?.readingSeconds ?? 0, reading.value.seconds))
/** 摘要格里的时长: 数字和单位连在一起, 手机上放不下时在「小时」和「分钟」之间换行 */
const totalTimeText = computed(() => (totalSeconds.value ? formatReadingTime(totalSeconds.value).replace(/(\d) /g, '$1 ') : t('bookInfo.none')))
const progressPct = computed(() => Math.round((book.value?.progress ?? 0) * 100))
const progressText = computed(() => {
  const p = book.value?.progress
  if (!p) return t('library.unread')
  if (p >= 0.995) return t('bookInfo.finished')
  return `${progressPct.value}%`
})

/** 字数 / 页数那一格: [标签, 值] */
const lengthCell = computed<[string, string] | null>(() => {
  const s = stats.value
  if (!s) return null
  if (s.pages) return [t('bookInfo.pages'), t('bookInfo.pagesValue', { n: formatCount(s.pages, lang.value) })]
  const kind = countKind(s)
  if (kind === 'none') return null
  const chars = t('bookInfo.charsValue', { n: formatCount(s.cjk, lang.value) })
  const words = t('bookInfo.wordsValue', { n: formatCount(s.words, lang.value) })
  if (kind === 'cjk') return [t('bookInfo.chars'), chars]
  if (kind === 'words') return [t('bookInfo.words'), words]
  return [t('bookInfo.length'), `${chars} · ${words}`]
})
const pagedFormat = computed(() => ['pdf', 'djvu', 'cbz', 'cbr'].includes(book.value?.format ?? ''))
const lengthPending = computed(() => {
  if (statsState.value === 'loading') return t('bookInfo.counting')
  if (statsState.value === 'cloud') return t('bookInfo.countAfterDownload')
  if (statsState.value === 'error') return t('bookInfo.countFailed')
  return ''
})

const secondsLeft = computed(() => {
  const b = book.value
  if (!b) return undefined
  const s = stats.value
  return estimateSecondsLeft({
    progress: b.progress,
    readingSeconds: totalSeconds.value,
    count: s && !s.pages ? s : undefined,
    since: restartFrom.value,
  })
})

function fmtDate(ts: number | undefined) {
  if (!ts) return ''
  return new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ts))
}
function languageName(code: string | undefined) {
  if (!code) return ''
  try {
    return new Intl.DisplayNames([locale.value], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

const marks = computed(() => {
  const list = annotations.value
  if (!list) return ''
  const bookmarks = list.filter(a => a.kind === 'bookmark').length
  const highlights = list.length - bookmarks
  const notes = list.filter(a => a.kind !== 'bookmark' && a.note?.trim()).length
  return t('bookInfo.marksValue', { bookmarks, highlights, notes })
})

/** 详情行: 没有值的行不显示 */
const readingRows = computed(() => {
  const b = book.value
  if (!b) return []
  const rows: Array<[string, string]> = []
  if (b.lastReadAt) rows.push([t('bookInfo.lastRead'), fmtDate(b.lastReadAt)])
  if (reading.value.days) rows.push([t('bookInfo.daysRead'), t('bookInfo.daysValue', { n: reading.value.days })])
  if (secondsLeft.value) rows.push([t('bookInfo.timeLeft'), formatReadingTime(secondsLeft.value)])
  if (marks.value) rows.push([t('bookInfo.marks'), marks.value])
  return rows
})
const bookRows = computed(() => {
  const b = book.value
  if (!b) return []
  const s = stats.value
  const rows: Array<[string, string]> = [[t('bookInfo.format'), formatLabelOf(b)]]
  if (size.value !== undefined) rows.push([t('bookInfo.fileSize'), formatBytes(size.value)])
  if (s?.chapters && s.chapters > 1) rows.push([t('bookInfo.chapters'), t('bookInfo.chaptersValue', { n: s.chapters })])
  const language = languageName(b.language)
  if (language) rows.push([t('bookInfo.language'), language])
  if (s?.publisher) rows.push([t('bookInfo.publisher'), s.publisher])
  const published = formatPublished(s?.published)
  if (published) rows.push([t('bookInfo.published'), published])
  if (b.publisher && !s?.publisher) rows.push([t('bookInfo.publisher'), b.publisher])
  if (b.publishedAt && !s?.published) rows.push([t('bookInfo.published'), b.publishedAt])
  if (b.isbn) rows.push([t('bookInfo.isbn'), b.isbn])
  if (b.tags.length) rows.push([t('bookInfo.tags'), b.tags.join(' · ')])
  if (b.doubanRating != null) rows.push([t('bookInfo.doubanRating'), `${b.doubanRating.toFixed(1)}/10`])
  rows.push([t('bookInfo.added'), fmtDate(b.addedAt)])
  if (b.source) rows.push([t('bookInfo.source'), b.source])
  return rows
})

const canClear = computed(() => totalSeconds.value > 0 || reading.value.days > 0)
async function clearRecords() {
  const b = book.value
  if (!b) return
  await confirmClearReading({ key: `id:${b.id}`, title: b.title, book: b })
}
</script>

<template>
  <AppModal
    v-if="book"
    :title="book.title"
    :description="shortAuthor(book.author) || t('common.anonymous')"
    @close="emit('close')"
  >
    <div ref="info" class="book-info">
      <section class="metadata-editor group">
        <div class="metadata-heading">
          <h3>{{ t(editing ? 'bookInfo.metadata' : 'bookInfo.identity') }}</h3>
          <button v-if="!editing" type="button" class="btn btn-ghost" @click="beginEdit">{{ t('bookInfo.editMetadata') }}</button>
        </div>
        <BookCoverEditor v-if="!editing" :book="book" />
        <button v-if="!editing && book.author" type="button" class="author-link" @click="emit('author', book.author)">{{ book.author }} · {{ t('bookInfo.findAuthorBooks') }}</button>
        <form v-if="editing" class="metadata-form" @submit.prevent="saveMetadata">
          <label>
            {{ t('layout.title') }}
            <input v-model="draft.title" class="input" required :aria-invalid="!draft.title.trim()" />
            <span v-if="!draft.title.trim()" role="alert">{{ t('bookInfo.missingTitle') }}</span>
          </label>
          <label>{{ t('bookInfo.author') }}<input v-model="draft.author" class="input" /></label>
          <label>{{ t('bookInfo.publisher') }}<input v-model="draft.publisher" class="input" /></label>
          <label>{{ t('bookInfo.published') }}<input v-model="draft.publishedAt" class="input" placeholder="YYYY-MM-DD" /></label>
          <label>{{ t('bookInfo.isbn') }}<input v-model="draft.isbn" class="input" /></label>
          <label>{{ t('bookInfo.tags') }}<input v-model="draft.tags" class="input" :placeholder="t('bookInfo.tagsHint')" /></label>
          <label>{{ t('bookInfo.doubanRating') }}<input v-model="draft.doubanRating" class="input" type="number" min="0" max="10" step="0.1" :placeholder="t('bookInfo.doubanRatingHint')" /></label>
          <span v-if="saveFailed" role="alert">{{ t('bookInfo.saveFailed') }}</span>
          <div class="metadata-actions">
            <button type="button" class="btn btn-ghost" :disabled="saving" @click="finishEdit">{{ t('common.cancel') }}</button>
            <button type="submit" class="btn btn-primary" :disabled="saving || !draft.title.trim()">{{ t('common.save') }}</button>
          </div>
        </form>
        <div v-if="!editing" class="metadata-external">
          <button type="button" class="btn btn-ghost btn-sm" @click="openDouban">{{ t('bookInfo.douban') }}</button>
          <span>{{ t('bookInfo.doubanHint') }}</span>
        </div>
      </section>
      <div class="summary">
        <div class="cell">
          <span class="cell-label">{{ t('bookInfo.progress') }}</span>
          <span class="cell-value">{{ progressText }}</span>
        </div>
        <div class="cell">
          <span class="cell-label">{{ t('bookInfo.totalTime') }}</span>
          <span class="cell-value duration">{{ totalTimeText }}</span>
        </div>
        <div class="cell" data-testid="book-info-length">
          <span class="cell-label">{{ lengthCell?.[0] ?? (pagedFormat ? t('bookInfo.pages') : t('bookInfo.chars')) }}</span>
          <span v-if="lengthCell" class="cell-value">{{ lengthCell[1] }}</span>
          <span v-else class="cell-value pending" :aria-busy="statsState === 'loading'">{{ lengthPending || t('bookInfo.none') }}</span>
        </div>
      </div>

      <section v-if="readingRows.length" class="group">
        <h3>{{ t('bookInfo.readingGroup') }}</h3>
        <dl>
          <template v-for="row in readingRows" :key="row[0]">
            <dt>{{ row[0] }}</dt>
            <dd>{{ row[1] }}</dd>
          </template>
        </dl>
      </section>

      <section class="group">
        <h3>{{ t('bookInfo.bookGroup') }}</h3>
        <dl>
          <template v-for="row in bookRows" :key="row[0]">
            <dt>{{ row[0] }}</dt>
            <dd>{{ row[1] }}</dd>
          </template>
        </dl>
      </section>

      <BookTranslationsRow :book-id="book.id" :title="book.title" />

      <div v-if="canClear" class="actions">
        <button type="button" class="btn btn-ghost btn-sm clear-btn" @click="clearRecords">
          {{ t('bookInfo.clear') }}
        </button>
        <span class="clear-hint">{{ t('bookInfo.clearHint') }}</span>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.book-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  padding: var(--space-5);
}
.summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.metadata-editor { min-width: 0; }
.group .metadata-heading h3 { margin: 0; }
.metadata-editor .book-cover { margin-block: var(--space-2) var(--space-3); }
.metadata-form [role="alert"] { color: var(--danger); }
.metadata-form label, .metadata-form input { min-width: 0; }
.metadata-heading { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); }
.author-link { border:0; padding:0; background:transparent; color:var(--brand); text-align:left; cursor:pointer; }
.metadata-form { display:grid; gap:var(--space-2); }
.metadata-form label { display:grid; gap:var(--space-1); color:var(--text-2); font-size:var(--fs-caption); }
.metadata-actions { display:flex; gap:var(--space-2); justify-content:flex-end; }
.metadata-external { display:flex; align-items:center; gap:var(--space-2); color:var(--text-3); font-size:var(--fs-caption); }
.cell {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-3);
}
.cell + .cell {
  border-left: 1px solid var(--border);
}
.cell-label {
  font-size: var(--fs-caption);
  color: var(--text-3);
}
.cell-value {
  font-size: var(--fs-subtitle);
  font-weight: var(--fw-semibold);
  color: var(--text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.cell-value.duration {
  word-break: keep-all;
}
.cell-value.pending {
  font-size: var(--fs-small);
  font-weight: var(--fw-regular);
  color: var(--text-3);
}
.group h3 {
  margin: 0 0 var(--space-2);
  font-size: var(--fs-caption);
  font-weight: var(--fw-medium);
  color: var(--text-3);
}
dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  margin: 0;
  font-size: var(--fs-body);
}
dt {
  color: var(--text-2);
}
dd {
  margin: 0;
  color: var(--text);
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border);
}
.clear-btn {
  color: var(--danger);
}
.clear-hint {
  font-size: var(--fs-caption);
  color: var(--text-3);
}
</style>
