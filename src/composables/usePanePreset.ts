import { computed, inject, type ComputedRef } from 'vue'
import { screenLayout } from '../services/adaptiveLayout'
import { readingViewport } from '../services/readingViewport'
import { useSettings } from '../stores/settings'

// A divider changes the available page width, not the device orientation or
// the reader's choice of paging vs scrolling. Manual overrides apply afterwards.
export function usePanePreset() {
  const width = inject<ComputedRef<number>>('readerPaneWidth')
  const settings = useSettings()
  return computed(() => {
    const base = settings.screenPreset
    if (!width?.value) return base
    const pane = screenLayout({ ...readingViewport.value, width: width.value })
    return {
      ...base,
      reader: { ...base.reader, maxColumnCount: pane.reader.maxColumnCount },
      pdf: { ...base.pdf, spreadMode: pane.pdf.spreadMode },
    }
  })
}
