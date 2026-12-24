type Result = 'done' | 'error' | 'cancelled'
type Event = 'start' | 'done' | 'error'
interface NativeSpeech {
  speak(text: string, voice: string, lang: string, rate: number, id: string): void
  stop(): void
  available?(): boolean
  voices?(): string
}
interface Sentence {
  text: string
  voice: string
  lang: string
  rate: number
  start(): void
  finish(result: Result): void
  started: boolean
}

/** Android 没有 pause：停止后保留当前句，恢复时重新读。编号标识一次播放，不是句子。 */
export function createAndroidSpeech(native: NativeSpeech) {
  const queue: Sentence[] = []
  let paused = false
  let serial = 0
  let active = ''
  function next() {
    const item = queue[0]
    if (!item || paused || active) return
    active = `speech-${++serial}`
    try { native.speak(item.text, item.voice, item.lang, item.rate, active) }
    catch { event(active, 'error') }
  }
  function event(id: string, state: Event) {
    const item = queue[0]
    if (!item || !active || active !== id) return
    if (state === 'start') {
      if (!item.started) { item.started = true; item.start() }
      return
    }
    active = ''
    queue.shift()
    item.finish(state)
    next()
  }
  return {
    event,
    enqueue(text: string, voice: string, lang: string, rate: number, start: () => void, finish: (result: Result) => void) {
      queue.push({ text, voice, lang, rate, start, finish, started: false })
      next()
    },
    pause() {
      paused = true
      if (active) { active = ''; native.stop() }
    },
    resume() { paused = false; next() },
    cancel() {
      const pending = queue.splice(0)
      paused = false
      active = ''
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
let player: ReturnType<typeof createAndroidSpeech> | undefined
export function androidSpeech() {
  const bridge = nativeTts()
  if (!player && bridge?.available?.()) {
    player = createAndroidSpeech(bridge)
    host.__lightreadNativeTtsDone = player.event
  }
  return player
}
