import { ref, type Ref } from 'vue'
import { t } from '../i18n'
import { askConfirm, deleteConfirmOptions } from '../services/confirm'
import { toast } from '../services/toast'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'

export function useBooklistDeletion(active: Ref<string>, renames: Ref<Record<string, string>>) {
  const library = useLibrary()
  const settings = useSettings()
  const deleting = ref(false)

  async function deleteBooklist(id: string) {
    const item = library.booklists.find(list => list.id === id)
    if (!item || deleting.value) return
    const series = settings.seriesIds.includes(id)
    const message = t(series ? 'series.deleteConfirm' : 'library.deleteBooklistConfirm', { name: item.name })
    deleting.value = true
    try {
      if (!await askConfirm(message, deleteConfirmOptions(series ? t('series.delete') : undefined))) return
      await library.deleteBooklist(id)
      if (series) settings.seriesIds = settings.seriesIds.filter(key => key !== id)
      if (active.value === id) active.value = ''
      delete renames.value[id]
      toast(t(series ? 'series.deleted' : 'library.booklistDeleted'), 'success')
    } catch (error) {
      toast(t('library.deleteFailed', { msg: String(error) }), 'error')
    } finally {
      deleting.value = false
    }
  }
  return { deleteBooklist, deleting }
}
