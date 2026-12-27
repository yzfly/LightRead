type Result = 'done' | 'error' | 'cancelled'
type Event = 'start' | 'done' | 'error'
interface NativeSpeech {
  speak(text: string, voice: string, lang: string, rate: number, id: string): void
  /** Same as speak, but after what is already being read (packages before 2.26.2 do not have it) */
  enqueue?(text: string, voice: string, lang: string, rate: number, id: string): void
  stop(): void
  available?(): boolean
  voices?(): string
  /** Package and version of the phone's speech engine */
  engine?(): string
}
interface Sentence {
  text: string
  voice: string
  lang: string
  rate: number
  start(): void
  finish(result: Result): void
  started: boolean
  /** Playback the engine knows it by; empty while it has not been handed over */
  id: string
}

/** Android 没有 pause：停止后保留当前句，恢复时重新读。编号标识一次播放，不是句子。 */
export function createAndroidSpeech(native: NativeSpeech) {
  const queue: Sentence[] = []
  let paused = false
  let serial = 0
  /**
   * Hand over the waiting sentences too, so that the engine prepares them and reads on without a break. Sending each
   * one only after the last had finished left a pause between all sentences (feedback 96e89363, 2026-12-27).
   */
  function next() {
    if (paused) return
    for (const item of [...queue]) {
      if (item.id || !queue.includes(item)) continue
      const following = queue[0] !== item
      if (following && !native.enqueue) return
      item.id = `speech-${++serial}`
      const id = item.id
      try {
        if (following) native.enqueue!(item.text, item.voice, item.lang, item.rate, id)
        else native.speak(item.text, item.voice, item.lang, item.rate, id)
      } catch { event(id, 'error') }
    }
  }
  function event(id: string, state: Event) {
    const item = queue.find(q => q.id && q.id === id)
    if (!item) return
    if (state === 'start') {
      if (!item.started) { item.started = true; item.start() }
      return
    }
    queue.splice(queue.indexOf(item), 1)
    item.finish(state)
    next()
  }
  /** What the engine still holds is dropped; late callbacks no longer match */
  const recall = () => {
    if (!queue.some(q => q.id)) return false
    for (const item of queue) item.id = ''
    return true
  }
  return {
    event,
    enqueue(text: string, voice: string, lang: string, rate: number, start: () => void, finish: (result: Result) => void) {
      queue.push({ text, voice, lang, rate, start, finish, started: false, id: '' })
      next()
    },
    pause() {
      paused = true
      if (recall()) native.stop()
    },
    resume() { paused = false; next() },
    cancel() {
      const pending = queue.splice(0)
      paused = false
      native.stop()
      for (const item of pending) item.finish('cancelled')
    },
  }
}

const host = globalThis as typeof globalThis & {
  LightReadSystemTts?: NativeSpeech
  __lightreadNativeTtsDone?: (id: string, state: Event) => void
}
export const nativeTts = () => host.LightReadSystemTts
export const systemEngine = () => { try { return nativeTts()?.engine?.() || undefined } catch { return undefined } }
let player: ReturnType<typeof createAndroidSpeech> | undefined
export function androidSpeech() {
  const bridge = nativeTts()
  if (!player && bridge?.available?.()) {
    player = createAndroidSpeech(bridge)
    host.__lightreadNativeTtsDone = player.event
  }
  return player
}
