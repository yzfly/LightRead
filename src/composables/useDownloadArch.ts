import { ref } from 'vue'
import { detectPlatform, downloadArch } from '../services/aboutLinks.ts'

/** Tauri supplies the binary architecture. Browsers may reveal it asynchronously. */
export function useDownloadArch() {
  const ua = navigator.userAgent
  const arch = ref(downloadArch(ua, __APP_ARCH__))
  const browser: Navigator & {
    userAgentData?: { getHighEntropyValues?(hints: string[]): Promise<{ architecture?: string; bitness?: string }> }
  } = navigator
  if (!__APP_ARCH__ && browser.userAgentData?.getHighEntropyValues && ['windows', 'mac', 'linux'].includes(detectPlatform(ua) ?? '')) {
    browser.userAgentData.getHighEntropyValues(['architecture', 'bitness']).then(hints => {
      arch.value = downloadArch(ua, hints.architecture, hints.bitness)
    }).catch(() => { /* Some browsers withhold processor information. */ })
  }
  return arch
}
