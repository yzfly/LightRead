<script setup lang="ts">
import { computed } from 'vue'
import AppModal from './AppModal.vue'
import { bookDownload, cancelBookDownload, retryBookDownload } from '../services/bookDownload'
import { t } from '../i18n'

const percent = computed(() => (bookDownload.progress == null ? null : Math.round(bookDownload.progress * 100)))
</script>

<template>
  <AppModal
    v-if="bookDownload.open"
    :title="bookDownload.title"
    :description="bookDownload.error ? undefined : t('sync.download.progress')"
    :initial-focus="bookDownload.error ? '.book-download-retry' : '.book-download-cancel'"
    @close="cancelBookDownload"
  >
    <div class="book-download">
      <p v-if="bookDownload.error" class="book-download-error" role="alert">{{ bookDownload.error }}</p>
      <template v-else>
        <div
          class="book-download-track"
          :class="{ indeterminate: percent == null }"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent ?? undefined"
          :aria-label="t('sync.download.progress')"
        >
          <span class="book-download-fill" :style="percent == null ? undefined : { width: `${percent}%` }" />
        </div>
        <span v-if="percent != null" class="book-download-percent" aria-hidden="true">{{ percent }}%</span>
      </template>
    </div>
    <template #footer>
      <div class="book-download-actions">
        <button type="button" class="btn book-download-cancel" @click="cancelBookDownload">{{ t('common.cancel') }}</button>
        <button v-if="bookDownload.error" type="button" class="btn btn-primary book-download-retry" @click="retryBookDownload">{{ t('sync.download.retry') }}</button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.book-download { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-5); }
.book-download-error { margin: 0; color: var(--danger); line-height: 1.6; overflow-wrap: anywhere; }
.book-download-track { position: relative; flex: 1; height: var(--space-2); overflow: hidden; border-radius: var(--radius-pill); background: var(--surface-2); }
.book-download-fill { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: inherit; background: var(--brand); transition: width 0.2s ease; }
.indeterminate .book-download-fill { width: 35%; animation: book-download-slide 1.2s ease-in-out infinite; }
.book-download-percent { min-width: 3em; text-align: right; font-size: var(--fs-small); color: var(--text-2); font-variant-numeric: tabular-nums; }
.book-download-actions { display: flex; justify-content: flex-end; gap: var(--space-3); }
.book-download-actions .btn { min-height: 44px; min-width: 88px; }
@keyframes book-download-slide { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
@media (prefers-reduced-motion: reduce) { .indeterminate .book-download-fill { animation: none; width: 100%; opacity: 0.4; } }
</style>
