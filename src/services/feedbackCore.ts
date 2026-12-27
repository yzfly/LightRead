/**
 * 读者反馈的纯函数 (无 DOM / 网络, 供 node --test): 校验、拼请求体、把服务端错误翻成界面文案键。
 * 接口: POST <账号服务>/v1/feedback, 见 docs/account-api.md「读者反馈」与 sync-server/src/feedback.ts
 */
export const FEEDBACK_KINDS = ['bug', 'feature', 'wish', 'other'] as const
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]

/** 与服务端一致 */
export const FEEDBACK_MAX_TEXT = 4000
export const FEEDBACK_MAX_CONTACT = 200
/** 诊断包超过这个大小就只带当前日志 (服务端上限 2.5 MB) */
export const FEEDBACK_MAX_LOG = 2.4 * 1024 * 1024

export interface FeedbackDraft {
  kind: FeedbackKind
  text: string
  contact: string
  includeLogs: boolean
}

export interface FeedbackPayload {
  kind: FeedbackKind
  text: string
  contact: string
  version: string
  platform: string
  log?: string
}

/** 能不能提交: 返回 null 表示可以, 否则是文案键 */
export function feedbackProblem(draft: Pick<FeedbackDraft, 'text' | 'contact'>): string | null {
  const text = draft.text.trim()
  if (!text) return 'feedback.errEmpty'
  if (text.length > FEEDBACK_MAX_TEXT) return 'feedback.errTooLong'
  if (draft.contact.trim().length > FEEDBACK_MAX_CONTACT) return 'feedback.errContact'
  return null
}

export function feedbackPayload(
  draft: FeedbackDraft,
  env: { version: string; platform: string },
  logBase64?: string,
): FeedbackPayload {
  const out: FeedbackPayload = {
    kind: draft.kind,
    text: draft.text.trim(),
    contact: draft.contact.trim(),
    version: env.version,
    platform: env.platform,
  }
  if (draft.includeLogs && logBase64) out.log = logBase64
  return out
}

/** HTTP 状态 / 网络错误 → 文案键 (status 0 表示没连上) */
export function feedbackErrorKey(status: number): string {
  if (status === 0) return 'feedback.errOffline'
  if (status === 429) return 'feedback.errRateLimited'
  if (status === 413) return 'feedback.errLogTooLarge'
  if (status === 400) return 'feedback.errInvalid'
  return 'feedback.errServer'
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(s)
}

/** A report sent from this device; the id is what lets it ask how things are going */
export interface SentFeedback {
  id: string
  at: number
  text: string
  status: string
  reply: string
  fixedIn: string
}
export const FEEDBACK_KEEP = 30
const SHOWN_TEXT = 80
const UUID = /^[0-9a-f-]{36}$/

export function parseSent(raw: string | null): SentFeedback[] {
  try {
    const list = JSON.parse(raw ?? '[]')
    return Array.isArray(list) ? list.filter(x => UUID.test(x?.id) && typeof x.text === 'string' && Number.isFinite(x.at)) : []
  } catch { return [] }
}

export function addSent(list: SentFeedback[], id: unknown, text: string, now: number): SentFeedback[] {
  if (typeof id !== 'string' || !UUID.test(id)) return list
  const short = text.trim().replace(/\s+/g, ' ')
  return [{ id, at: now, text: short.length > SHOWN_TEXT ? short.slice(0, SHOWN_TEXT) + '…' : short, status: 'new', reply: '', fixedIn: '' }, ...list].slice(0, FEEDBACK_KEEP)
}

export function mergeStatus(list: SentFeedback[], items: unknown): SentFeedback[] {
  if (!Array.isArray(items)) return list
  const byId = new Map(items.map(x => [x?.id, x]))
  const text = (v: unknown, fallback: string) => typeof v === 'string' ? v : fallback
  return list.map(s => {
    const now = byId.get(s.id)
    return now ? { ...s, status: text(now.status, s.status), reply: text(now.reply, s.reply), fixedIn: text(now.fixedIn, s.fixedIn) } : s
  })
}

const STATUS_KEYS = ['new', 'seen', 'planned', 'done', 'wontfix']
export const feedbackStatusKey = (status: string) => `feedback.status.${STATUS_KEYS.includes(status) ? status : 'seen'}`
