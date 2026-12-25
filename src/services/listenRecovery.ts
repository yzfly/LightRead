/** Retry the same chunk in its prefetch slot. A cancelled session cannot submit another request. */
export async function synthWithRetry<T>(synth: () => Promise<T>, opts: {
  enabled(): boolean
  active(): boolean
  paused(): boolean
  waiting(value: boolean): void
  delay(ms: number): Promise<void>
  retryable(error: unknown): boolean
  recoverable?(error: unknown): boolean
}) {
  let failures = 0
  let announced = false
  try {
    while (opts.active()) {
      try {
        return await synth()
      } catch (error) {
        if (!opts.retryable(error) || !opts.active()) throw error
        failures++
        const recover = () => opts.enabled() && (opts.recoverable?.(error) ?? true)
        if (failures > 1 && !recover()) throw error
        if (!announced && recover()) {
          announced = true
          opts.waiting(true)
        }
        // Use the Android background clock as well as ordinary JS timers.
        let left = Math.min(10000, 600 * 2 ** Math.min(failures - 1, 5))
        while (opts.active() && (left > 0 || opts.paused())) {
          if (failures > 1 && !recover()) throw error
          const step = left > 0 ? Math.min(left, 500) : 500
          await opts.delay(step)
          left -= step
        }
      }
    }
    throw new DOMException('Stopped', 'AbortError')
  } finally {
    if (announced) opts.waiting(false)
  }
}

export function sleepCountdown(deadline: number, now: number) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

/** Network outages can recover unattended. Credentials, service limits and invalid audio need attention. */
export function onlineRetryPolicy(engine: { kind: string; retryable?(error: unknown): boolean; unproven?(): boolean }) {
  return {
    retryable: (error: unknown) => engine.kind === 'edge' || !!engine.retryable?.(error),
    recoverable: (error: unknown) => engine.kind === 'edge'
      ? !/构造请求失败|未返回音频|HTTP error: 4(?!08|29)/i.test(String(error))
      : /^cloud_tts:network:/.test(String((error as Error)?.message ?? error)) && !engine.unproven?.(),
  }
}
