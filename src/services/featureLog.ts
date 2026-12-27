/**
 * One line per finished operation in the diagnostic log, so that a report from a phone we do not have can still be
 * traced: `[listen] session engine=system sentences=42 gapMid=1840 outcome=stopped`.
 *
 * Values are numbers, booleans and short codes only. Text goes through `code()`, which drops everything a title, a
 * sentence or a file name is made of, so book content cannot get in by mistake. Still pass codes, never reader data.
 * No dependencies: services that run under plain Node in tests import it too. diagnostics.ts installs the sink.
 */
export type LogFields = Record<string, string | number | boolean | null | undefined>
type Level = 'info' | 'warn' | 'error'
type Sink = (level: Level, area: string, message: string) => void

let sink: Sink | null = null
export const setFeatureLogSink = (next: Sink | null) => { sink = next }

/** A short machine code: Latin letters, digits and . _ : / + - only, no spaces */
export function code(value: string): string {
  const text = value.trim()
  return text.length <= 60 && /^[\w.:/+-]+$/.test(text) ? text : 'other'
}

export function fieldText(fields: LogFields): string {
  return Object.entries(fields).flatMap(([key, value]) => {
    if (value === undefined || value === null || value === '') return []
    if (typeof value === 'number') return Number.isFinite(value) ? [`${key}=${Math.round(value * 100) / 100}`] : []
    return [`${key}=${typeof value === 'string' ? code(value) : value}`]
  }).join(' ')
}

/** What failed, without the message: messages can quote addresses, titles or file names */
export function errorCode(error: unknown): string {
  const e = error as { name?: unknown; message?: unknown; code?: unknown; status?: unknown } | null | undefined
  if (e?.name === 'AbortError') return 'cancelled'
  const text = String(e?.message ?? error)
  const own = /^([a-z][a-z_]{2,30}:[a-z_]{2,30})(?::|$)/.exec(text)?.[1]
  if (own) return own
  if (typeof e?.code === 'string' && e.code) return code(e.code)
  if (typeof e?.status === 'number' && e.status) return `http_${e.status}`
  const http = /\b(?:HTTP|status)\D{0,3}([45]\d\d)\b/i.exec(text)?.[1]
  if (http) return `http_${http}`
  return typeof e?.name === 'string' ? code(e.name) : typeof error
}

export function logFeature(area: string, event: string, fields: LogFields = {}, level: Level = 'info') {
  sink?.(level, area, `${event} ${fieldText(fields)}`.trim())
}

/** Run an operation and log how long it took and how it ended. The error goes on to the caller unchanged. */
export async function logged<T>(
  area: string, event: string, fields: LogFields, run: () => Promise<T>, result?: (value: T) => LogFields,
): Promise<T> {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  try {
    const value = await run()
    logFeature(area, event, { ...fields, ms: ms(), outcome: 'ok', ...result?.(value) })
    return value
  } catch (error) {
    const reason = errorCode(error)
    const cancelled = reason === 'cancelled'
    logFeature(area, event, { ...fields, ms: ms(), outcome: cancelled ? 'cancelled' : 'failed', error: cancelled ? undefined : reason }, cancelled ? 'info' : 'warn')
    throw error
  }
}

const KNOWN_AI = ['openai.com', 'deepseek.com', 'aliyuncs.com', 'siliconflow.cn', 'siliconflow.com', 'moonshot.cn', 'moonshot.ai',
  'bigmodel.cn', 'z.ai', 'volces.com', 'openrouter.ai', 'anthropic.com', 'googleapis.com', 'xiaomimimo.com', 'minimaxi.com',
  'minimax.io', 'groq.com', 'mistral.ai', 'x.ai', 'jiangshu.ai']

/** Public services by name; a reader's own server is only "custom" (or "local") */
export function serviceName(url: string): string {
  let host = ''
  try { host = new URL(url).hostname } catch { return 'invalid' }
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(host)) return 'local'
  return KNOWN_AI.find(known => host === known || host.endsWith(`.${known}`)) ?? 'custom'
}
