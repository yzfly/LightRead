<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../../i18n'
import { useSettings } from '../../stores/settings'
import { cancelPdfOcrDownload, installPdfOcr, ocrMegabytes, pdfOcrStatus, type PdfOcrPack } from '../services/pdfOcr'
import AppModal from './AppModal.vue'

const props = defineProps<{ bookId: string; file: Blob; pages: number }>()
const emit = defineEmits<{ close: []; ready: [] }>()
const settings = useSettings()
type Phase =
  | { kind: 'checking' }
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
    const { hasOcrReflow } = await import('../../services/pdfReflow/client')
    const pack = await pdfOcrStatus()
    const cached = await hasOcrReflow(props.bookId, props.file, pack.version)
    if (closed) return
    if (cached) emit('ready')
    else phase.value = { kind: 'offer', pack }
  } catch {
    if (!closed) phase.value = { kind: 'failed', step: 'check' }
  }
}
onMounted(check)

async function start() {
  const s = phase.value
  if (s.kind !== 'offer') return
  if (!s.pack.installed) {
    phase.value = { kind: 'downloading', received: s.pack.downloaded, total: s.pack.bytes }
    try {
      await installPdfOcr(settings.httpProxy, received => {
        if (phase.value.kind === 'downloading') phase.value.received = received
      })
      phase.value = { kind: 'checking' }
    } catch {
      if (!closed) phase.value = { kind: 'failed', step: 'download' }
      return
    }
  }
  if (!closed) emit('ready')
}

function cancel() {
  clearTimeout(slowTimer)
  if (closed) return
  closed = true
  if (phase.value.kind === 'downloading') void cancelPdfOcrDownload().catch(() => {})
}

function close() {
  cancel()
  emit('close')
}

onBeforeUnmount(cancel)
</script>

<template>
  <AppModal v-if="phase.kind !== 'checking' || slow" :title="t('pdfOcr.title')" @close="close">
    <div class="ocr-info">
      <p v-if="phase.kind === 'failed'" role="alert">{{ t(phase.step === 'check' ? 'pdfOcr.checkFailed' : 'pdfOcr.failed') }}</p>
      <p v-else-if="phase.kind === 'checking'" role="status">{{ t('pdfOcr.checking') }}</p>
      <template v-else-if="phase.kind === 'offer'">
        <p>{{ t('pdfOcr.explain', { pages }) }}</p>
        <p v-if="!phase.pack.installed" class="ocr-detail">{{ t('pdfOcr.pack', { size: ocrMegabytes(phase.pack.bytes) }) }}</p>
      </template>
      <template v-else>
        <p>{{ t('pdfOcr.downloading', { pct: percent }) }}</p>
        <progress :aria-label="t('pdfOcr.name')" :value="phase.received" :max="phase.total" />
        <p class="ocr-detail">{{ ocrMegabytes(phase.received) }} / {{ ocrMegabytes(phase.total) }} MB</p>
      </template>
    </div>
    <template #footer>
      <div class="ocr-actions">
        <button class="btn" @click="close">{{ phase.kind === 'downloading' ? t('localChat.stopDownload') : t('common.cancel') }}</button>
        <button v-if="phase.kind === 'failed'" class="btn btn-primary" @click="check">{{ t('localModel.retry') }}</button>
        <button v-else-if="phase.kind === 'offer'" class="btn btn-primary" @click="start">
          {{ phase.pack.installed ? t('pdfOcr.start') : t('pdfOcr.install') }}
        </button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.ocr-info { padding: var(--space-4) var(--space-5); line-height: 1.65; }
.ocr-info p { margin: 0; }
.ocr-info progress { width: 100%; height: 8px; accent-color: var(--brand); }
.ocr-info .ocr-detail { color: var(--text-2); margin-top: var(--space-2); font-size: 14px; }
.ocr-actions { display: flex; gap: var(--space-3); }
.ocr-actions .btn { flex: 1; white-space: normal; line-height: 1.3; }
.ocr-actions .btn-primary { flex: 1.6; }
</style>
