<script setup lang="ts">
import { ref } from 'vue'
import { useLibrary } from '../stores/library'
import { getStorage, type BookMeta } from '../storage'
import { t } from '../i18n'
import { logged } from '../services/featureLog'
import { photoCover, saveBookCover } from '../services/bookCover'

const props = defineProps<{ book: BookMeta }>()
const library = useLibrary()
const chooser = ref<HTMLInputElement>()
const busy = ref(false)
const error = ref('')
async function change(file: File | null) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  let failed: string = 'layout.badImage'
  try {
    await logged('library', 'cover', { remove: !file }, async () => {
      const image = file ? await photoCover(file) : null
      failed = file ? 'layout.coverSaveFailed' : 'bookInfo.coverRemoveFailed'
      await saveBookCover(await getStorage(), props.book, library.coverUrls, image)
    })
  } catch {
    error.value = failed
  } finally {
    busy.value = false
  }
}
function choose() {
  const file = chooser.value?.files?.[0]
  if (!file || !chooser.value) return
  chooser.value.value = ''
  void change(file)
}
</script>

<template>
  <section class="book-cover text-cover" :aria-label="t('layout.cover')">
    <img v-if="library.coverUrls[book.id]" :src="library.coverUrls[book.id]" :alt="t('layout.cover')" />
    <div v-else class="cover-title" aria-hidden="true"><span>{{ book.title }}</span></div>
    <div class="controls">
      <div class="actions">
        <input ref="chooser" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="choose" />
        <button class="btn btn-sm" :disabled="busy" @click="chooser?.click()">{{ t(book.hasCover ? 'bookInfo.changeCover' : 'bookInfo.chooseCover') }}</button>
        <button v-if="book.hasCover" class="btn btn-ghost btn-sm" :disabled="busy" @click="change(null)">{{ t(book.format === 'txt' ? 'layout.removeCover' : 'bookInfo.removeCover') }}</button>
      </div>
      <small>{{ t('layout.coverHint') }}</small>
      <small v-if="error" role="alert">{{ t(error) }}</small>
    </div>
  </section>
</template>

<style scoped>
.book-cover, .actions { display: flex; align-items: center; gap: var(--space-3); }
.actions { flex-wrap: wrap; gap: var(--space-1); }
.actions button { min-height: 44px; }
.controls { flex: 1; min-width: 0; }
small { display: block; margin-top: var(--space-1); color: var(--text-2); font-size: var(--fs-caption); line-height: 1.5; }
small[role="alert"] { color: var(--danger); }
img, .cover-title { width: 66px; height: 94px; object-fit: cover; border-radius: var(--radius-sm); background: var(--surface-2); }
.cover-title { padding: var(--space-2); overflow: hidden; font-size: var(--fs-caption); overflow-wrap: anywhere; }
.cover-title span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
</style>
