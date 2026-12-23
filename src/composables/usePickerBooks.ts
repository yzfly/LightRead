import { computed, ref, type Ref } from 'vue'
import { useLibrary } from '../stores/library'
import { toast } from '../services/toast'
import { t } from '../i18n'

export function usePickerBooks(selection: Ref<string[]>, visible: Ref<boolean>) {
  const library = useLibrary()
  const adding = ref(false)
  const pendingBooks = computed(() => Object.fromEntries(library.booklists.map(list => {
    const existing = new Set(library.booklistBookIds[list.id] ?? [])
    return [list.id, selection.value.filter(id => !existing.has(id))]
  })))

  async function addPickerBooks(id: string) {
    const list = library.booklists.find(item => item.id === id)
    const ids = pendingBooks.value[id]
    if (!list || !ids?.length || adding.value) return
    adding.value = true
    try {
      await library.addBooksToBooklist(id, ids)
      toast(t('library.addedToBooklist', { count: ids.length, name: list.name }), 'success')
      visible.value = false
    } catch {
      toast(t('series.addFailed'), 'error')
    } finally {
      adding.value = false
    }
  }

  return { pendingBooks, adding, addPickerBooks }
}
