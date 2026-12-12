/**
 * 删除一本书的阅读记录时, 本机记下当时读到的进度: 之后「预计还需」按删除之后读的那段算本人速度
 * (时长清零而进度还在, 直接相除会把剩余时间算得少得离谱; bookInfoCore 的 estimateSecondsLeft 的 since)。
 * 只存在这台设备上 (别的设备同步到删除时不知道当时的进度, 按通常速度估算)。
 */
const KEY = 'lightread-reading-restart'

function load(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** 记下这几本书删除阅读记录时的进度 */
export function rememberReadingRestart(entries: ReadonlyArray<{ id: string; progress?: number }>): void {
  const map = load()
  for (const { id, progress } of entries) map[id] = Math.min(1, Math.max(0, progress ?? 0))
  try { localStorage.setItem(KEY, JSON.stringify(map)) } catch { /* 存不下只影响估算 */ }
}

/** 这本书删除阅读记录时的进度; 没删过 (或不是在这台设备上删的) 返回 undefined */
export function readingRestartOf(id: string): number | undefined {
  const v = load()[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}
