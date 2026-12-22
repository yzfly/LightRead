<script setup lang="ts">
import { t } from '../i18n'
import { errorText } from '../services/errorText'
import type { ImportResult } from '../services/importer'
import AppModal from './AppModal.vue'

defineProps<{ failures: ImportResult[] }>()
defineEmits<{ close: []; retry: [] }>()
</script>

<template>
  <AppModal :title="t('bulk.failed', { n: failures.length })" @close="$emit('close')">
    <ul>
      <li v-for="(item, i) of failures" :key="i">
        <strong>{{ item.fileName }}</strong>
        <div>{{ errorText(item.error, t('library.saveFileFailed')) }}</div>
      </li>
    </ul>
    <template #footer>
      <div class="actions">
        <button class="btn" @click="$emit('close')">{{ t('common.close') }}</button>
        <button class="btn btn-primary" @click="$emit('retry')">{{ t('bulk.retry') }}</button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
ul { padding: 0 20px; list-style: none; overflow-wrap: anywhere; font-size: var(--fs-body); }
li { padding: 10px 0; color: var(--text-2); }
li + li { border-top: 1px solid var(--border); }
strong { color: var(--text); }
.actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
