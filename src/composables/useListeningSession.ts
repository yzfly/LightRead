import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import type { ListenTtsState } from '../services/listenMediaKeys'
import { onWindowMessage, tellWindows } from '../services/windowBus'

interface ListeningSession {
  path: string
  title: string
  detail: string
  paused: boolean
  toggle(): void
  stop(): void
}

export const listeningSession = shallowRef<ListeningSession>()

export function useListeningSession(state: Ref<ListenTtsState>, controls: {
  title(): string
  detail(): string
  toggle(): void
  stop(): void
}) {
  const router = useRouter()
  const path = router.currentRoute.value.path
  const clear = () => {
    if (listeningSession.value?.stop === controls.stop) listeningSession.value = undefined
  }
  // Only one window reads aloud at a time
  watch(state, status => { if (status === 'playing') void tellWindows({ type: 'listening' }) })
  const stopMessages = onWindowMessage(message => {
    if (message.type === 'listening' && state.value === 'playing') controls.toggle()
  })
  onBeforeUnmount(stopMessages)
  watch([state, controls.title, controls.detail], ([status, title, detail]) => {
    if (status === 'stopped') return clear()
    listeningSession.value = {
      path, title, detail, paused: status === 'paused', toggle: controls.toggle, stop: controls.stop,
    }
  }, { flush: 'sync' })
  onBeforeUnmount(clear)
}
