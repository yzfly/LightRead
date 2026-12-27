<script setup lang="ts">
/**
 * 书籍信息里的「译文」一行 (桌面与 App 共用): 正文翻译在本机为这本书存了多少译文, 可删除
 * (各种语言的译文与整本翻译的进度; 这本书的显示方式与「译成」照旧)。没存译文时不显示。
 */
import { textLang } from '../i18n/locale.ts'
import { computed, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { askConfirm, deleteConfirmOptions } from '../services/confirm'
import { toast } from '../services/toast'
import { logEvent } from '../services/diagnostics'
import { formatBytes, formatCount } from '../services/bookInfoCore'
import { bookTranslationStats, clearBookTranslations } from '../services/bookTranslate'

const props = defineProps<{ bookId: string; title: string }>()
const settings = useSettings()
const lang = computed(() => (textLang(settings.language)))
const stats = ref<{ count: number; bytes: number } | null>(null)
const busy = ref(false)

onMounted(async () => {
  try {
    stats.value = await bookTranslationStats(props.bookId)
  } catch (e) {
    logEvent('warn', 'book-translate', 'book stats failed', e)
  }
})

async function remove() {
  const s = stats.value
  if (!s?.count || busy.value) return
  const message = t('reader.translateDeleteConfirm', { title: props.title, n: formatCount(s.count, lang.value), size: formatBytes(s.bytes) })
  if (!(await askConfirm(message, deleteConfirmOptions(t('reader.translateDeleteTitle'))))) return
  busy.value = true
  try {
    await clearBookTranslations(props.bookId)
    stats.value = { count: 0, bytes: 0 }
    toast(t('reader.translateDeleted'), 'success')
  } catch (e) {
    logEvent('error', 'book-translate', 'delete failed', e)
    toast(t('reader.translateDeleteFailed'), 'error')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="stats?.count" class="tr-row" data-testid="book-info-translations">
    <span class="tr-label">{{ t('reader.translateSaved') }}</span>
    <span class="tr-value">{{ t('reader.translateSavedValue', { n: formatCount(stats.count, lang), size: formatBytes(stats.bytes) }) }}</span>
    <button type="button" class="btn btn-ghost btn-sm tr-delete" :disabled="busy" @click="remove">{{ t('common.delete') }}</button>
  </div>
</template>

<style scoped>
.tr-row {
  display: flex;
  align-items: center;
  gap: var(--space-2) var(--space-4);
  font-size: var(--fs-body);
}
.tr-label {
  flex-shrink: 0;
  color: var(--text-2);
}
.tr-value {
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.tr-delete {
  flex-shrink: 0;
  color: var(--danger);
}
@media (pointer: coarse) {
  .tr-delete {
    min-height: 44px;
  }
}
</style>
