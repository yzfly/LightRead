import { t } from '../../i18n'
import { toast } from '../../services/toast'

const KEY = 'lightread.oneHandTip'
let hide: (() => void) | undefined

/** Explains the gestures at the first tap with one-handed page turns on, once per device, in every reader (feedback 09f56b9d) */
export function showOneHandTip(): void {
  try {
    if (localStorage.getItem(KEY)) return
    localStorage.setItem(KEY, '1')
  } catch {
    return
  }
  // Long enough to read three gestures
  hide = toast(t('reader.oneHandTip'), 'info', 8000)
}

/** Panels close the hint so that it never covers their title */
export const hideOneHandTip = (): void => hide?.()
