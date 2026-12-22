<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../i18n'
import type { BookMeta } from '../storage'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { removeLocalFile, webdavSyncConfigured } from '../services/sync'
import { errorText } from '../services/errorText'
import { toast } from '../services/toast'

const props = defineProps<{ books: BookMeta[]; paper: boolean }>()
const emit = defineEmits<{ close: []; removed: [id: string] }>()
const library = useLibrary()
const settings = useSettings()
const count = props.books.length
const first = props.books[0]
const busy = ref<'local' | 'library'>()
const status = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

const warning = computed(() => {
  if (count === 1) {
    const key = props.paper ? 'library.deletePaperConfirm' : first.format === 'pdf' ? 'library.deletePdfConfirm' : 'library.deleteConfirm'
    return t(key, { title: first.title })
  }
  const key = props.paper ? 'library.batchDeletePapersConfirm'
    : props.books.some(b => b.format === 'pdf') ? 'library.batchDeleteWithAgentConfirm' : 'library.batchDeleteConfirm'
  return t(key, { count })
})
const localUnavailable = computed(() => {
  if (props.books.some(b => b.noSync || b.cloudHash)) return t('library.removeLocalUnavailable')
  if (!webdavSyncConfigured() || !settings.webdavSyncFiles) return t('library.removeLocalSetup')
  return ''
})

function close() {
  if (busy.value === 'library') return
  controller.abort()
  emit('close')
}

async function remove(mode: 'local' | 'library') {
  if (busy.value || (mode === 'local' && localUnavailable.value)) return
  busy.value = mode
  let deleted = 0
  try {
    for (const book of props.books) {
      if (controller.signal.aborted) return
      if (mode === 'local') {
        status.value = t('library.removeLocalChecking', { title: book.title })
        const prefix = status.value
        await removeLocalFile(book.id, fraction => { status.value = prefix + ' ' + Math.round(fraction * 100) + '%' }, controller.signal)
      } else {
        await library.removeBook(book.id)
      }
      deleted++
      emit('removed', book.id)
    }
    toast(mode === 'local' ? t('library.removeLocalDone', { count })
      : count === 1 ? t('library.deleted') : t('library.batchDeleted', { count }), 'success')
  } catch (err) {
    if (controller.signal.aborted) return
    const msg = errorText(err, t('common.unknownError'))
    const key = mode === 'local' ? 'library.removeLocalFailed'
      : count === 1 ? 'library.deleteFailed' : 'library.batchDeleteFailed'
    toast(t(key, { deleted, msg }), 'error', 7000)
  } finally {
    if (!controller.signal.aborted) emit('close')
  }
}
</script>

<template>
  <AppModal :title="count === 1 ? first.title : t('library.batchDeleteTitle', { count })" initial-focus=".confirm-cancel" @close="close">
    <div class="removal">
      <section v-if="books.some(book => !book.cloudHash)">
        <button type="button" class="btn btn-primary remove-local" :disabled="!!busy || !!localUnavailable" @click="remove('local')">
          {{ t('library.removeLocal') }}
        </button>
        <p role="status">{{ status || localUnavailable || t('library.removeLocalHint') }}</p>
      </section>
      <section>
        <button type="button" class="btn btn-danger confirm-accept" :disabled="!!busy" @click="remove('library')">
          {{ t('book.removeFromLibrary') }}
        </button>
        <p class="confirm-message">{{ warning }}</p>
      </section>
    </div>
    <template #footer>
      <button type="button" class="btn confirm-cancel" :disabled="busy === 'library'" @click="close">{{ t('common.cancel') }}</button>
    </template>
  </AppModal>
</template>

<style scoped>
.removal { padding: 20px; }
section + section { margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--border); }
.btn { min-height: 44px; }
section .btn { width: 100%; }
p { margin: 8px 0 0; color: var(--text-2); font-size: var(--fs-body); line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
