import { watch } from 'vue'
import { onBackButtonPress } from '@tauri-apps/api/app'

/** Without a listener Tauri walks WebView history, including previously closed books. */
export function useAndroidMainBack(enabled = () => true, closeLayer?: () => boolean) {
  const lifecycle = window.LightReadLifecycle
  if (!lifecycle?.moveTaskToBack) return
  watch(enabled, (active, _, cleanup) => {
    if (!active) return
    let disposed = false
    const listener = onBackButtonPress(() => {
      // Tauri broadcasts Back to all listeners. Sheets have their own handler.
      if (disposed || !enabled() || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (!closeLayer?.()) lifecycle.moveTaskToBack()
    }).catch(error => console.warn('Main tab Back listener unavailable', error))
    cleanup(() => {
      disposed = true
      void listener.then(handle => handle?.unregister())
    })
  }, { immediate: true })
}
