<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { t } from '../i18n'
import PdfOcrDialog from './PdfOcrDialog.vue'

defineProps<{ bookId: string; done: number[]; pages: number; canFollow: boolean; following: boolean; prepared: number }>()
const emit = defineEmits<{ extend: [pages: number[]]; follow: [enabled: boolean] }>()
const choosing = ref(false)

async function extend(pages?: number[]) {
  choosing.value = false
  // Unmount the modal's navigation guard before reopening the expanded book.
  await nextTick()
  if (pages) emit('extend', pages)
}
</script>

<template>
  <div class="ocr-continue">
    <span class="progress-full">{{ t('pdfOcr.done', { done: done.length + prepared, pages }) }}</span>
    <span class="progress-short" :aria-label="t('pdfOcr.done', { done: done.length + prepared, pages })">{{ done.length + prepared }} / {{ pages }}</span>
    <button v-if="canFollow" class="btn auto" :title="t('pdfOcr.aheadHint')" :aria-pressed="following" @click="emit('follow', !following)">
      <i aria-hidden="true"></i>{{ t('pdfOcr.ahead') }}
    </button>
    <button class="btn more" @click="choosing = true">{{ t('pdfOcr.more') }}</button>
    <PdfOcrDialog v-if="choosing" :book-id="bookId" :pages="pages" :done="done" @close="choosing = false" @ready="extend" />
  </div>
</template>

<style scoped>
.ocr-continue {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  color: var(--text-2);
  font-size: var(--fs-small);
  font-variant-numeric: tabular-nums;
}
.progress-short { display: none; }
@media (max-width: 480px) {
  .progress-short { display: inline; }
  .progress-full { display: none; }
}
.ocr-continue .btn {
  flex-shrink: 0;
  color: var(--brand);
  min-height: var(--icon-btn);
  padding-inline: var(--space-1);
  background: transparent;
  border: none;
}
.ocr-continue .auto { color: var(--text); }
.auto i {
  display: inline-flex;
  align-items: center;
  width: var(--space-8);
  height: var(--space-5);
  border-radius: var(--radius-pill);
  background: var(--text-3);
}
.auto i::after {
  content: '';
  width: var(--space-4);
  height: var(--space-4);
  margin-inline: calc(var(--space-1) / 2);
  border-radius: 50%;
  background: var(--card);
}
.auto[aria-pressed="true"] i { justify-content: flex-end; background: var(--brand); }
</style>
