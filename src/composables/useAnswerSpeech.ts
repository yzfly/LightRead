import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { t } from '../i18n'
import { chatPlainText } from '../services/chatMarkdown'
import { toast } from '../services/toast'
import { resetEdgeFailure, speakText, splitSpeechText, stopSpeech } from '../services/tts'
import { onWindowMessage, tellWindows } from '../services/windowBus'
import { listeningSession } from './useListeningSession'

// Speech engines are shared with the book reader. One turn owns them until stopped or replaced.
const current = shallowRef<symbol>()
let detach: (() => void) | undefined

function release() {
  current.value = undefined
  detach?.()
  detach = undefined
}

export function stopAnswerSpeech() {
  if (!current.value) return
  release()
  stopSpeech()
}

export function useAnswerSpeech(text: () => string) {
  const owner = Symbol()
  const playing = computed(() => current.value === owner)
  const waiting = ref(false)
  const stop = () => { if (playing.value) stopAnswerSpeech() }
  onBeforeUnmount(stop)
  watch(text, stop)

  async function toggle() {
    if (playing.value) return stop()
    const plain = chatPlainText(text()).replace(/ \(https?:\/\/[^\s]+\)/gi, '')
    const chunks = splitSpeechText(plain, 240)
    if (!chunks.length) return
    stopAnswerSpeech()
    listeningSession.value?.stop()
    resetEdgeFailure()
    waiting.value = false
    current.value = owner
    // A fresh run token also protects a rapid stop and restart of the same turn.
    const off = onWindowMessage(message => { if (message.type === 'listening') stop() })
    const unwatch = watch(listeningSession, session => { if (session && !session.paused) stop() }, { flush: 'sync' })
    const cleanup = () => { off(); unwatch() }
    detach = cleanup
    void tellWindows({ type: 'listening' })
    try {
      for (const chunk of chunks) {
        const result = await speakText(chunk, offline => { if (detach === cleanup) waiting.value = offline })
        if (detach !== cleanup || result === 'cancelled') break
      }
    } catch {
      if (detach === cleanup) toast(t('tts.error'), 'error')
    } finally {
      if (detach === cleanup) release()
    }
  }

  return { playing, waiting, toggle }
}
