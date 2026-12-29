<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { ocrMegabytes, pdfOcr, type PdfOcrPack } from '../services/pdfOcr'
import { nextScanPages, parseScanPages, scanPageRanges } from '../services/pdfReflow/scanPages'
import AppModal from './AppModal.vue'

const props = withDefaults(defineProps<{ bookId: string; file?: Blob; pages: number; done?: number[] }>(), { done: () => [] })
const remaining = computed(() => props.pages - props.done.length)
const mode = ref<'count' | 'range' | 'all'>(props.done.length && remaining.value > 10 ? 'count' : 'all')
const amount = ref(String(Math.min(10, remaining.value)))
const range = ref('')
const selection = computed(() => {
  if (mode.value === 'range') {
    const parsed = parseScanPages(range.value, props.pages)
    const done = new Set(props.done)
    return parsed?.filter(page => !done.has(page)) ?? null
  }
  if (mode.value === 'count' && !/^[0-9]+$/.test(amount.value.trim())) return null
  const count = mode.value === 'all' ? remaining.value : Number(amount.value)
  return Number.isSafeInteger(count) && count > 0 && count <= remaining.value
    ? nextScanPages(props.pages, props.done, count) : null
})
const problem = computed(() => {
  if (selection.value) return selection.value.length ? '' : t('pdfOcr.exists')
  if (mode.value === 'range') return range.value.trim() ? t('pdfOcr.invalid', { pages: props.pages }) : ''
  return amount.value ? t('pdfOcr.badCount', { count: remaining.value }) : ''
})
const emit = defineEmits<{ close: []; ready: [pages?: number[], refresh?: boolean] }>()
const settings = useSettings()
type Phase =
  | { kind: 'checking' }
  | { kind: 'legacy' }
  | { kind: 'failed'; step: 'check' | 'download' }
  | { kind: 'offer'; pack: PdfOcrPack }
  | { kind: 'downloading'; received: number; total: number }
const phase = ref<Phase>({ kind: 'checking' })
const percent = computed(() => {
  const s = phase.value
  return s.kind === 'downloading' ? Math.min(100, Math.floor(s.received * 100 / s.total)) : 0
})
let closed = false
/** 多数情况一瞬间就查完，过一会儿还没好才显示，免得窗口闪一下 */
const slow = ref(false)
const slowTimer = setTimeout(() => { slow.value = true }, 350)

async function check() {
  phase.value = { kind: 'checking' }
  try {
    const { cachedScan } = await import('../services/pdfReflow/client')
    const pack = await (await pdfOcr()).status()
    const cached = props.file && await cachedScan(props.bookId, props.file, pack.version)
    if (closed) return
    if (cached === 'legacy' && pack.installed) phase.value = { kind: 'legacy' }
    else if (cached) emit('ready')
    else phase.value = { kind: 'offer', pack }
  } catch {
    if (!closed) phase.value = { kind: 'failed', step: 'check' }
  }
}
onMounted(check)

async function start() {
  const s = phase.value
  if (s.kind !== 'offer') return
  const pages = selection.value
  if (!pages?.length) return
  if (!s.pack.installed) {
    phase.value = { kind: 'downloading', received: s.pack.downloaded, total: s.pack.bytes }
    try {
      await (await pdfOcr()).install(settings.httpProxy, received => {
        if (phase.value.kind === 'downloading') phase.value.received = received
      })
      phase.value = { kind: 'checking' }
    } catch {
      if (!closed) phase.value = { kind: 'failed', step: 'download' }
      return
    }
  }
  if (!closed) emit('ready', pages)
}

function cancel() {
  clearTimeout(slowTimer)
  if (closed) return
  closed = true
  if (phase.value.kind === 'downloading') void pdfOcr().then(ocr => ocr.cancel()).catch(() => {})
}

function close() {
  cancel()
  emit('close')
}

onBeforeUnmount(cancel)
</script>

<template>
  <AppModal v-if="phase.kind !== 'checking' || slow" :title="t(done.length ? 'pdfOcr.more' : 'pdfOcr.title')" @close="close">
    <div class="ocr-info">
      <p v-if="phase.kind === 'failed'" role="alert">{{ t(phase.step === 'check' ? 'pdfOcr.checkFailed' : 'pdfOcr.failed') }}</p>
      <p v-else-if="phase.kind === 'checking'" role="status">{{ t('pdfOcr.checking') }}</p>
      <p v-else-if="phase.kind === 'legacy'">{{ t('pdfOcr.legacy') }}</p>
      <template v-else-if="phase.kind === 'offer'">
        <p v-if="!done.length">{{ t('pdfOcr.explain', { pages }) }}</p>
        <p v-else>{{ t('pdfOcr.current', { range: scanPageRanges(done) }) }}</p>
        <div v-if="remaining > 1" class="segmented" role="group" :aria-label="t('pdfOcr.scope')">
          <button v-for="key in (['count', 'range', 'all'] as const)" :key="key" :class="{ active: mode === key }" :aria-pressed="mode === key" @click="mode = key">
            {{ key === 'count' ? t('pdfOcr.count') : key === 'range' ? t('pdfOcr.pick') : t(done.length ? 'pdfOcr.rest' : 'pdfOcr.all') }}
          </button>
        </div>
        <div v-if="mode === 'count'" class="ocr-count">
          <button v-for="n in [10, 20].filter(n => n <= remaining)" :key="n" class="btn" :aria-pressed="amount === String(n)" @click="amount = String(n)">
            {{ t('pdfOcr.batch', { count: n }) }}
          </button>
          <input v-model="amount" class="input" inputmode="numeric" :aria-label="t('pdfOcr.amount')" :aria-invalid="!!problem" @keydown.enter="start" />
        </div>
        <input v-if="mode === 'range'" v-model="range" class="input ocr-range" :placeholder="t('pdfOcr.example')" :aria-label="t('pdfOcr.pick')" :aria-invalid="!!problem" @keydown.enter="start" />
        <p v-if="problem" class="ocr-detail ocr-error" role="alert">{{ problem }}</p>
        <p v-else-if="selection?.length && (done.length || mode !== 'all')" class="ocr-detail" aria-live="polite">{{ t('pdfOcr.next', { range: scanPageRanges(selection) }) }}</p>
        <p v-if="!done.length && mode !== 'all'" class="ocr-detail">{{ t('pdfOcr.range') }}</p>
        <p v-if="!phase.pack.installed" class="ocr-detail">{{ t('pdfOcr.pack', { size: ocrMegabytes(phase.pack.bytes) }) }}</p>
      </template>
      <template v-else>
        <p>{{ t('pdfOcr.downloading', { pct: percent }) }}</p>
        <progress :aria-label="t('pdfOcr.name')" :value="phase.received" :max="phase.total" />
        <p class="ocr-detail">{{ ocrMegabytes(phase.received) }} / {{ ocrMegabytes(phase.total) }} MB</p>
      </template>
    </div>
    <template #footer>
      <div v-if="phase.kind === 'legacy'" class="ocr-actions">
        <button class="btn" @click="emit('ready')">{{ t('pdfOcr.cached') }}</button>
        <button class="btn btn-primary" @click="emit('ready', undefined, true)">{{ t('pdfOcr.refresh') }}</button>
      </div>
      <div v-else class="ocr-actions">
        <button class="btn" @click="close">{{ phase.kind === 'downloading' ? t('localChat.stopDownload') : t('common.cancel') }}</button>
        <button v-if="phase.kind === 'failed'" class="btn btn-primary" @click="check">{{ t('localModel.retry') }}</button>
        <button v-else-if="phase.kind === 'offer'" class="btn btn-primary" :disabled="!selection?.length" @click="start">
          {{ phase.pack.installed ? t('pdfOcr.start') : t('pdfOcr.install') }}
        </button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.ocr-info { padding: var(--space-4) var(--space-5); line-height: 1.65; }
.ocr-info .segmented { display: flex; margin-top: var(--space-3); }
.ocr-info .segmented button { flex: 1; justify-content: center; padding-inline: var(--space-1); min-height: var(--icon-btn); }
.ocr-info p { margin: 0; overflow-wrap: anywhere; }
.ocr-count, .ocr-range { margin-top: var(--space-3); width: 100%; }
.ocr-count { display: flex; gap: var(--space-2); }
.ocr-count .btn { flex-shrink: 0; padding-inline: var(--space-2); }
.ocr-count .btn[aria-pressed=true] { border-color: var(--brand); color: var(--brand); }
.ocr-count .input { min-width: 0; flex: 1; }
.ocr-info .input { font-size: var(--fs-body); }
.ocr-info .ocr-detail.ocr-error { color: var(--danger); }
.ocr-info progress { width: 100%; height: 8px; accent-color: var(--brand); }
.ocr-info .ocr-detail { color: var(--text-2); margin-top: var(--space-2); font-size: var(--fs-body); }
.ocr-actions { display: flex; gap: var(--space-3); }
.ocr-actions .btn { flex: 1; white-space: normal; line-height: 1.3; }
.ocr-actions .btn-primary { flex: 1.6; }
</style>
