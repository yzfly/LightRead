import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useSettings } from '../stores/settings'
import type { ListenTtsState } from '../services/listenMediaKeys'
import { nextSleepMode, type SleepMode } from '../services/sleepTimer'

// `pause` also runs when listening is already paused: the readers end the background sound there.
export function useSleepTimer(state: Ref<ListenTtsState>, pause: () => void, changed?: (mode: SleepMode) => void) {
  const settings = useSettings()
  const sleepMode = ref<SleepMode>(0)
  const sleepAt = ref(0)
  let expired = false

  function setSleep(mode: SleepMode) {
    expired = false
    sleepMode.value = mode
    sleepAt.value = typeof mode === 'number' && mode > 0 ? Date.now() + mode * 60000 : 0
    changed?.(mode)
  }

  function sleepPause() {
    setSleep(0)
    expired = true
    pause()
  }

  watch(state, (current, previous) => {
    if (current === 'stopped') return setSleep(0)
    if (current !== 'playing') return
    const mode = nextSleepMode(previous, sleepMode.value, settings.ttsAutoSleep, settings.ttsSleepMinutes, expired)
    expired = false
    if (mode !== sleepMode.value) setSleep(mode)
  }, { flush: 'sync' })
  onBeforeUnmount(() => setSleep(0))
  return { sleepMode, sleepAt, setSleep, sleepPause }
}
