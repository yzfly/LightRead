/**
 * 读者反馈 (应用内「反馈问题或建议」): 匿名可用, 登录时附带账号.
 *  - POST /v1/feedback: { kind, text, contact?, version, platform, log? }, log 是诊断包 zip 的 base64 (用户勾选才有)
 *  - 管理 (ADMIN_TOKEN): GET /v1/admin/feedback 列表, GET /v1/admin/feedback/<id>/log 下载日志,
 *    POST /v1/admin/feedback/<id> 改状态 / 备注. 每三天由维护者拉一次新反馈 (scripts/feedback-digest.mjs)
 *  - D1 表 feedback (migrations/0003_feedback.sql), 日志存 R2 feedback/<id>.zip, 180 天后删日志、留文字
 */
import type { D1Database, Env, R2Bucket } from './index'
import { bump, fail, ipRateKey, isObj, json, readBody } from './index'

export const FEEDBACK_KINDS = ['bug', 'feature', 'wish', 'other'] as const
export const FEEDBACK_STATUSES = ['new', 'seen', 'planned', 'done', 'wontfix'] as const
export const FEEDBACK_SOURCES = ['app', 'email', 'agent', 'web'] as const
export const FEEDBACK_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]

const MAX_TEXT = 4000
const MAX_CONTACT = 200
const MAX_NOTE = 2000
const MAX_REPLY = 1000
const MAX_STATUS_IDS = 50
/** 诊断包 zip 上限 (解码后); 客户端超过时只带当前日志 */
export const MAX_FEEDBACK_LOG = 2.5 * 1024 * 1024
/** 请求体上限: base64 膨胀 4/3 再留余量给文字 */
const MAX_FEEDBACK_BODY = Math.ceil((MAX_FEEDBACK_LOG * 4) / 3) + 64 * 1024
/** 每个 IP 每天最多 10 条 */
const FEEDBACK_IP_DAILY = 10
const LOG_RETENTION_MS = 180 * 24 * 3600_000
const ADMIN_LIST_MAX = 200
export const FEEDBACK_MAILBOX = 'lightread@inbox.jiangshu.ai'

const logKey = (id: string) => `feedback/${id}.zip`
const ID_RE = /^[0-9a-f-]{36}$/

export interface FeedbackInput {
  kind: FeedbackKind
  text: string
  contact: string
  version: string
  platform: string
  log: Uint8Array | null
}

export type FeedbackRecordInput = {
  kind: FeedbackKind
  text: string
  contact?: string
  version?: string
  platform?: string
  accountId?: string | null
  accountEmail?: string | null
  logSize?: number
  source?: string
  priority?: string
  wishId?: string | null
  createdAt?: number
}

/** Create the canonical record shared by App feedback, email, Agent and wishes. */
export async function createFeedbackRecord(db: D1Database, input: FeedbackRecordInput): Promise<{ id: string; createdAt: number }> {
  const id = crypto.randomUUID()
  const createdAt = input.createdAt ?? Date.now()
  await db.prepare(
    `INSERT INTO feedback(
      id,created_at,kind,text,contact,version,platform,account_id,account_email,log_size,status,note,source,priority,wish_id
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(
    id, createdAt, input.kind, input.text, input.contact ?? '', input.version ?? '', input.platform ?? '',
    input.accountId ?? null, input.accountEmail ?? null, input.logSize ?? 0, 'new', '',
    input.source ?? 'app', input.priority ?? 'p2', input.wishId ?? null,
  ).run()
  return { id, createdAt }
}

export async function notifyCreatedFeedback(env: Env, input: FeedbackRecordInput & { id: string; createdAt: number }): Promise<void> {
  return notifyFeedback(env, {
    id: input.id,
    kind: input.kind,
    text: input.text,
    contact: input.contact ?? '',
    version: input.version ?? '',
    platform: input.platform ?? '',
    accountEmail: input.accountEmail ?? null,
    logSize: input.logSize ?? 0,
    createdAt: input.createdAt,
    source: input.source,
    priority: input.priority,
    wishId: input.wishId,
  })
}

/**
 * New reader feedback is also sent to the author mailbox. The mailbox is the
 * LightRead's dedicated inbox. The email Worker stores the message and
 * forwards a copy to the author's address, which currently routes to QQ.
 * Keep the diagnostic ZIP in R2 and point the author to the admin page instead
 * of duplicating a potentially large attachment in every notification.
 */
export function feedbackNotificationText(input: {
  id: string
  kind: string
  text: string
  contact: string
  version: string
  platform: string
  accountEmail: string | null
  logSize: number
  createdAt?: number
  source?: string
  priority?: string
  wishId?: string | null
}): string {
  const kindName = input.kind === 'bug' ? '问题' : input.kind === 'feature' ? '功能建议' : input.kind === 'wish' ? '许愿' : '其他'
  const sourceName = input.source === 'email' ? '邮件' : input.source === 'agent' ? 'Agent' : input.source === 'web' ? '网页' : 'App'
  const receivedAt = input.createdAt ? new Date(input.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : ''
  const lines = [
    `轻阅收到新的读者反馈（${kindName} · ${sourceName}）`,
    '',
    input.text,
    '',
    `反馈 ID：${input.id}`,
    ...(receivedAt ? [`收到时间（北京时间）：${receivedAt}`] : []),
    ...(input.priority ? [`优先级：${input.priority}`] : []),
    `平台：${input.platform || '未填写'}    版本：${input.version || '未填写'}`,
  ]
  if (input.contact) lines.push(`联系邮箱：${input.contact}`)
  if (input.accountEmail && input.accountEmail !== input.contact) lines.push(`轻阅账号：${input.accountEmail}`)
  if (input.logSize > 0) lines.push(`诊断日志：已附在后台，可登录 https://sync.jiangshu.ai/admin 下载`)
  if (input.wishId) lines.push(`许愿箱会话：${input.wishId}`)
  lines.push('', '后台入口：https://sync.jiangshu.ai/admin')
  return lines.join('\n')
}

async function notifyFeedback(env: Env, input: {
  id: string
  kind: string
  text: string
  contact: string
  version: string
  platform: string
  accountEmail: string | null
  logSize: number
  createdAt?: number
  source?: string
  priority?: string
  wishId?: string | null
}): Promise<void> {
  if (!env.RESEND_API_KEY || !env.AUTHOR_EMAIL) return
  const text = feedbackNotificationText(input)
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [env.AUTHOR_EMAIL],
        subject: `轻阅新读者反馈 · ${input.kind === 'bug' ? '问题' : input.kind === 'feature' ? '功能建议' : input.kind === 'wish' ? '许愿' : '其他'} · ${input.source || 'app'} · ${input.platform || '未填写'}`,
        text,
      }),
    })
    if (!res.ok) console.warn('feedback notification failed', res.status)
  } catch (error) {
    // Notification failure must never make a successfully stored feedback look
    // like a failed submission to the reader.
    console.warn('feedback notification error', error instanceof Error ? error.message : String(error))
  }
}

const shortStr = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function decodeBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** 校验请求体; 不合法返回错误码 */
export function parseFeedback(body: unknown): FeedbackInput | string {
  if (!isObj(body)) return 'invalid_feedback'
  const kind = body.kind
  if (typeof kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) return 'invalid_kind'
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > MAX_TEXT) return 'invalid_text'
  let log: Uint8Array | null = null
  if (body.log !== undefined && body.log !== null) {
    if (typeof body.log !== 'string') return 'invalid_log'
    log = decodeBase64(body.log)
    // zip 以 PK\x03\x04 开头
    if (!log || log.length < 4 || log.length > MAX_FEEDBACK_LOG || log[0] !== 0x50 || log[1] !== 0x4b) return 'invalid_log'
  }
  return {
    kind: kind as FeedbackKind,
    text,
    contact: shortStr(body.contact, MAX_CONTACT),
    version: shortStr(body.version, 32),
    platform: shortStr(body.platform, 32),
    log,
  }
}

export async function submitFeedback(
  request: Request,
  env: Env,
  account: { id: string; email: string } | null,
  beijingDay: string,
  retryAfter: number,
  waitUntil: (promise: Promise<unknown>) => void = () => undefined,
): Promise<Response> {
  const raw = await readBody(request, MAX_FEEDBACK_BODY)
  if (!raw) return fail(413, 'too_large')
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(raw))
  } catch {
    return fail(400, 'invalid_feedback')
  }
  const input = parseFeedback(body)
  if (typeof input === 'string') return fail(400, input)
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  if ((await bump(env.DB, await ipRateKey(env, 'feedback', ip, beijingDay), beijingDay)) > FEEDBACK_IP_DAILY) {
    return fail(429, 'rate_limited', retryAfter)
  }
  const id = crypto.randomUUID()
  const now = Date.now()
  if (input.log) {
    await env.DOCS.put(logKey(id), input.log, { httpMetadata: { contentType: 'application/zip' } })
  }
  await env.DB.prepare(
    'INSERT INTO feedback(id, created_at, kind, text, contact, version, platform, account_id, account_email, log_size, status, note, source, priority) ' +
      "VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'new', '', 'app', 'p2')",
  )
    .bind(id, now, input.kind, input.text, input.contact, input.version, input.platform,
      account?.id ?? null, account?.email ?? null, input.log?.length ?? 0)
    .run()
  waitUntil(notifyFeedback(env, {
    id,
    kind: input.kind,
    text: input.text,
    contact: input.contact,
    version: input.version,
    platform: input.platform,
    accountEmail: account?.email ?? null,
    logSize: input.log?.length ?? 0,
    createdAt: now,
    source: 'app',
    priority: 'p2',
  }))
  return json(201, { id })
}

interface FeedbackRow {
  id: string
  created_at: number
  kind: string
  text: string
  contact: string
  version: string
  platform: string
  account_email: string | null
  log_size: number
  status: string
  note: string
  source: string
  priority: string
  wish_id: string | null
  reply: string
  fixed_in: string
}

const toItem = (r: FeedbackRow) => ({
  id: r.id,
  createdAt: Number(r.created_at),
  kind: r.kind,
  text: r.text,
  contact: r.contact,
  version: r.version,
  platform: r.platform,
  accountEmail: r.account_email,
  logSize: Number(r.log_size),
  status: r.status,
  note: r.note,
  source: r.source || 'app',
  priority: r.priority || 'p2',
  wishId: r.wish_id,
  reply: r.reply ?? '',
  fixedIn: r.fixed_in ?? '',
})

const NO_STORE = { 'cache-control': 'no-store' }

/** Send one digest for the backlog that existed before per-feedback notices were enabled. */
export async function notifyNewFeedback(env: Env, db: D1Database): Promise<Response> {
  if (!env.RESEND_API_KEY || !env.AUTHOR_EMAIL) return json(503, { error: 'email_not_configured' }, NO_STORE)
  const rows = await db
    .prepare("SELECT id, created_at, kind, text, contact, version, platform, account_email, log_size, status, note, source, priority, wish_id FROM feedback WHERE status = 'new' ORDER BY created_at DESC LIMIT 200")
    .all<FeedbackRow>()
  if (!rows.results.length) return json(200, { sent: false, count: 0 }, NO_STORE)
  const items = rows.results.map((row) => feedbackNotificationText({
    id: row.id,
    kind: row.kind,
    text: row.text,
    contact: row.contact,
    version: row.version,
    platform: row.platform,
    accountEmail: row.account_email,
    logSize: Number(row.log_size),
    createdAt: Number(row.created_at),
    source: row.source,
    priority: row.priority,
    wishId: row.wish_id,
  }))
  const text = [
    `轻阅读者反馈待处理汇总（${items.length} 条）`,
    '',
    ...items.map((item, index) => `===== ${index + 1} =====\n${item}`),
  ].join('\n')
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [env.AUTHOR_EMAIL],
        subject: `轻阅读者反馈待处理 · ${items.length} 条`,
        text,
      }),
    })
    if (!res.ok) {
      console.warn('feedback backlog notification failed', res.status)
      return json(502, { error: 'email_failed' }, NO_STORE)
    }
    return json(200, { sent: true, count: items.length }, NO_STORE)
  } catch (error) {
    console.warn('feedback backlog notification error', error instanceof Error ? error.message : String(error))
    return json(502, { error: 'email_failed' }, NO_STORE)
  }
}

/** GET /v1/admin/feedback?status=new|seen|…|all&since=<ms>&limit=<n> (新的在前) */
export async function listFeedback(db: D1Database, search: string): Promise<Response> {
  const q = new URLSearchParams(search)
  const status = q.get('status') ?? 'all'
  if (status !== 'all' && !(FEEDBACK_STATUSES as readonly string[]).includes(status)) {
    return json(400, { error: 'invalid_status' }, NO_STORE)
  }
  const since = Number(q.get('since') ?? 0)
  const limit = Math.min(ADMIN_LIST_MAX, Math.max(1, Number(q.get('limit') ?? 100) || 100))
  if (!Number.isFinite(since) || since < 0) return json(400, { error: 'invalid_since' }, NO_STORE)
  const where = ['created_at >= ?1']
  const args: unknown[] = [since]
  if (status !== 'all') {
    where.push('status = ?2')
    args.push(status)
  }
  const rows = await db
    .prepare(`SELECT * FROM feedback WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ${limit}`)
    .bind(...args)
    .all<FeedbackRow>()
  const counts = await db
    .prepare('SELECT status, COUNT(*) AS n FROM feedback GROUP BY status')
    .all<{ status: string; n: number }>()
  return json(200, {
    items: rows.results.map(toItem),
    counts: Object.fromEntries(counts.results.map(c => [c.status, Number(c.n)])),
  }, NO_STORE)
}

/** GET /v1/admin/feedback/<id>/log */
export async function feedbackLog(bucket: R2Bucket, id: string): Promise<Response> {
  if (!ID_RE.test(id)) return json(400, { error: 'invalid_id' }, NO_STORE)
  const obj = await bucket.get(logKey(id))
  if (!obj) return json(404, { error: 'not_found' }, NO_STORE)
  return new Response(obj.body, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="feedback-${id.slice(0, 8)}.zip"`,
      ...NO_STORE,
    },
  })
}

/** POST /v1/admin/feedback/<id> { status?, note? } */
export async function updateFeedback(request: Request, db: D1Database, id: string): Promise<Response> {
  if (!ID_RE.test(id)) return json(400, { error: 'invalid_id' }, NO_STORE)
  const raw = await readBody(request, 8 * 1024)
  let body: unknown
  try {
    body = raw ? JSON.parse(new TextDecoder().decode(raw)) : undefined
  } catch { /* 下面按非法处理 */ }
  if (!isObj(body)) return json(400, { error: 'invalid_body' }, NO_STORE)
  const sets: string[] = []
  const args: unknown[] = []
  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !(FEEDBACK_STATUSES as readonly string[]).includes(body.status)) {
      return json(400, { error: 'invalid_status' }, NO_STORE)
    }
    args.push(body.status)
    sets.push(`status = ?${args.length}`)
  }
  if (body.note !== undefined) {
    if (typeof body.note !== 'string' || body.note.length > MAX_NOTE) return json(400, { error: 'invalid_note' }, NO_STORE)
    args.push(body.note)
    sets.push(`note = ?${args.length}`)
  }
  if (body.reply !== undefined) {
    if (typeof body.reply !== 'string' || body.reply.length > MAX_REPLY) return json(400, { error: 'invalid_reply' }, NO_STORE)
    args.push(body.reply.trim())
    sets.push(`reply = ?${args.length}`)
  }
  if (body.fixedIn !== undefined) {
    if (typeof body.fixedIn !== 'string' || !/^(\d{1,4}(\.\d{1,4}){1,3})?$/.test(body.fixedIn)) return json(400, { error: 'invalid_version' }, NO_STORE)
    args.push(body.fixedIn)
    sets.push(`fixed_in = ?${args.length}`)
  }
  if (!sets.length) return json(400, { error: 'invalid_body' }, NO_STORE)
  args.push(id)
  const row = await db
    .prepare(`UPDATE feedback SET ${sets.join(', ')} WHERE id = ?${args.length} RETURNING *`)
    .bind(...args)
    .first<FeedbackRow>()
  if (!row) return json(404, { error: 'not_found' }, NO_STORE)
  return json(200, toItem(row), NO_STORE)
}

/**
 * POST /v1/feedback/status { ids }: how the reader's own reports are going. The random id, known only to the device
 * that sent the report, is the key. Only status, public reply and version: never the text, the contact or the note.
 */
export async function feedbackStatus(request: Request, db: D1Database): Promise<Response> {
  const raw = await readBody(request, 8 * 1024)
  let body: unknown
  try { body = raw ? JSON.parse(new TextDecoder().decode(raw)) : undefined } catch { /* rejected below */ }
  const ids = isObj(body) && Array.isArray(body.ids) ? body.ids : []
  if (!ids.length || ids.length > MAX_STATUS_IDS || !ids.every(id => typeof id === 'string' && ID_RE.test(id))) {
    return json(400, { error: 'invalid_ids' }, NO_STORE)
  }
  const rows = await db
    .prepare(`SELECT id, status, reply, fixed_in FROM feedback WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(',')})`)
    .bind(...ids)
    .all<Pick<FeedbackRow, 'id' | 'status' | 'reply' | 'fixed_in'>>()
  return json(200, { items: rows.results.map(r => ({ id: r.id, status: r.status, reply: r.reply, fixedIn: r.fixed_in })) }, NO_STORE)
}

/** 定时清理: 180 天前的反馈删日志 (文字保留) */
export async function cleanupFeedbackLogs(env: Env, now: number): Promise<void> {
  const old = await env.DB
    .prepare('SELECT id FROM feedback WHERE log_size > 0 AND created_at < ?1 LIMIT 200')
    .bind(now - LOG_RETENTION_MS)
    .all<{ id: string }>()
  if (!old.results.length) return
  await env.DOCS.delete(old.results.map(r => logKey(r.id)))
  await env.DB.batch(old.results.map(r => env.DB.prepare('UPDATE feedback SET log_size = 0 WHERE id = ?1').bind(r.id)))
}
