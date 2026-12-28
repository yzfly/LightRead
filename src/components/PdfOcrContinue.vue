<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { t } from '../i18n'
import PdfOcrDialog from './PdfOcrDialog.vue'

defineProps<{ bookId: string; done: number[]; pages: number }>()
const emit = defineEmits<{ extend: [pages: number[]] }>()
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
    <span>{{ t('pdfOcr.done', { done: done.length, pages }) }}</span>
    <button class="btn" @click="choosing = true">{{ t('pdfOcr.more') }}</button>
    <PdfOcrDialog v-if="choosing" :book-id="bookId" :pages="pages" :done="done" @close="choosing = false" @ready="extend" />
  </div>
</template>

<style scoped>
.ocr-continue {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  color: var(--text-2);
  font-size: var(--fs-small);
  font-variant-numeric: tabular-nums;
}
.ocr-continue .btn { flex-shrink: 0; color: var(--brand); min-height: var(--icon-btn); }
</style>
