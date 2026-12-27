import { errorCode, logFeature, type LogFields } from './featureLog.ts'

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]
const longest = (list: number[]) => list.length ? Math.max(...list) : undefined

/**
 * One listening session, summed up in one log line (milliseconds). It answers what readers describe as "choppy" or
 * "keeps stopping": was it the pause between sentences, slow synthesis, or the connection, and with which engine.
 */
export class ListenStats {
  private started = performance.now()
  private engines: string[] = []
  private first?: number
  private sentences = 0
  private gaps: number[] = []
  private lastDone = 0
  private synth: number[] = []
  private audio = 0
  private bytes = 0
  private waits: number[] = []
  private waitFrom = 0
  private retries = new Map<string, number>()
  private error?: string
  private outcome = 'stopped'
  private ended = false
  private details: LogFields

  constructor(details: LogFields) { this.details = details }

  engine(kind: string) { if (this.engines.at(-1) !== kind) this.engines.push(kind) }

  sentence() {
    const now = performance.now()
    this.first ??= now - this.started
    this.sentences++
    if (this.lastDone) this.gaps.push(now - this.lastDone)
    this.lastDone = 0
  }

  /** System speech only: this sentence is over. The next start tells how long it was silent */
  sentenceDone() { this.lastDone = performance.now() }

  chunk(ms: number, seconds: number, bytes: number) {
    this.synth.push(ms)
    this.audio += seconds
    this.bytes += bytes
  }

  /** Waiting before the first sound is `first`, not a stall */
  wait(waiting: boolean) {
    const now = performance.now()
    if (waiting) this.waitFrom = this.first === undefined ? 0 : now
    else if (this.waitFrom) { this.waits.push(now - this.waitFrom); this.waitFrom = 0 }
  }

  /** The reader paused: silence from here on is wanted */
  paused() { this.wait(false); this.lastDone = 0 }

  retry(error: unknown) {
    const reason = errorCode(error)
    this.retries.set(reason, (this.retries.get(reason) ?? 0) + 1)
  }

  failed(error: unknown) { this.error ??= errorCode(error) }
  finish(outcome: 'finished' | 'error') { this.outcome = outcome }

  end() {
    if (this.ended) return
    this.ended = true
    this.wait(false)
    const total = (list: number[]) => list.reduce((a, b) => a + b, 0)
    logFeature('listen', 'session', {
      engine: this.engines.join('+') || 'none',
      ...this.details,
      seconds: Math.round((performance.now() - this.started) / 1000),
      first: this.first && Math.round(this.first),
      sentences: this.sentences,
      ...(this.gaps.length ? { gapMid: Math.round(middle(this.gaps)), gapMax: Math.round(longest(this.gaps)!) } : {}),
      ...(this.synth.length ? {
        chunks: this.synth.length, synthMid: Math.round(middle(this.synth)), synthMax: Math.round(longest(this.synth)!),
        audioSeconds: Math.round(this.audio), kb: Math.round(this.bytes / 1024),
      } : {}),
      stalls: this.waits.length,
      ...(this.waits.length ? { stallMax: Math.round(longest(this.waits)!), stallTotal: Math.round(total(this.waits)) } : {}),
      retries: [...this.retries].map(([reason, n]) => `${reason}:${n}`).join('+').slice(0, 60),
      outcome: this.outcome,
      error: this.error,
    }, this.outcome === 'error' ? 'warn' : 'info')
  }
}
