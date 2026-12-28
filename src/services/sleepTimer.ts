import type { ListenTtsState } from './listenMediaKeys'

export type SleepMode = number | 'chapter'

export function sleepMinutes(value: unknown): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 240 ? n : 30
}

// Resume only starts a fresh timer after a timed pause. A manual cancellation
// stays in effect through transport controls, seeks and voice changes.
export function nextSleepMode(previous: ListenTtsState, mode: SleepMode, enabled: boolean, minutes: number, expired = false) {
  if (mode || !enabled || (previous !== 'stopped' && !expired)) return mode
  return sleepMinutes(minutes)
}
