import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { sleepCountdown } from '../services/listenRecovery'
import { sleep } from '../services/audioQueue'

export function useListenCountdown(deadline: Ref<number>, onDue: () => void) {
  const now = ref(Date.now())
  const refresh = () => { now.value = Date.now() }
  document.addEventListener('visibilitychange', refresh)
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', refresh))
  watch(deadline, async (end, _, cleanup) => {
    if (!end) return
    let active = true
    cleanup(() => { active = false })
    while (active) {
      refresh()
      if (now.value >= end) {
        onDue()
        return
      }
      await sleep(Math.min(1000, end - now.value))
    }
  }, { flush: 'sync' })
  return computed(() => deadline.value ? sleepCountdown(deadline.value, now.value) : '')
}
