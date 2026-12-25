import { ref, watch } from 'vue'
import { t } from '../i18n'
import { askConfirm } from '../services/confirm'
import { pdfOcr, supportsPdfOcr } from '../services/pdfOcr'
import { toast } from '../services/toast'

/** 设置「数据」里 PDF 离线识别包的占用与删除; 没下载过时 bytes 为 0 */
export function usePdfOcrStorage(visible: () => boolean) {
  const bytes = ref(0)
  const removing = ref(false)

  watch(visible, async shown => {
    if (!shown || !supportsPdfOcr()) return
    try {
      const pack = await (await pdfOcr()).status()
      bytes.value = pack.installed ? pack.bytes : pack.downloaded
    } catch {
      bytes.value = 0
    }
  }, { immediate: true })

  async function remove() {
    if (!await askConfirm(t('pdfOcr.removeConfirm'), { title: t('pdfOcr.name'), confirmLabel: t('common.delete'), danger: true })) return
    removing.value = true
    try {
      await (await pdfOcr()).remove()
      bytes.value = 0
      toast(t('pdfOcr.removed'), 'success')
    } catch {
      toast(t('pdfOcr.removeFailed'), 'error')
    } finally {
      removing.value = false
    }
  }

  return { bytes, removing, remove }
}
