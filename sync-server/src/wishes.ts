import wasm from './wishes.wasm'
import { WISH_MAILBOX } from './wishMail'
import {
  authenticate,
  base64url,
  bump,
  CORS,
  fail,
  ipRateKey,
  isAuthor,
  matchesServiceToken,
  json,
  noContent,
  readBody,
  sha256Hex,
  today,
  type Env,
} from './index'
import { agentCard, parseA2A, a2aResult } from './wishA2A'
import { createFeedbackRecord, notifyCreatedFeedback } from './feedback'

type FileRef = { id: string; name: string; size: number }
type Message = { author: string; text: string; at: number; files: FileRef[] }
type Thread = { state: string; messages: Message[]; expires: number | null }
type Row = {
  parent: string | null
  id: string
  owner: string
  payload: string
  source: string
  revision: number
  updated: number
  expires: number | null
}
const reply = (status: number, body: unknown) => json(status, body, { 'cache-control': 'no-store' })
const key = (row: Pick<Row, 'owner'>, file: FileRef) => `u/${row.owner}/wishes/${file.id}`
const token = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
const fileKeys = (row: Row) =>
  (JSON.parse(row.payload) as Thread).messages.flatMap((m) => m.files.map((f) => key(row, f)))

function apply(command: unknown) {
  const core = new WebAssembly.Instance(wasm).exports as {
    memory: WebAssembly.Memory
    reserve(n: number): number
    apply(): number
    output(): number
  }
  const bytes = new TextEncoder().encode(JSON.stringify(command))
  const input = core.reserve(bytes.length)
  new Uint8Array(core.memory.buffer, input, bytes.length).set(bytes)
  const length = core.apply()
  return JSON.parse(new TextDecoder().decode(new Uint8Array(core.memory.buffer, core.output(), length))) as
    { Ok: Thread | null; Err?: never } | { Err: string; Ok?: never }
}

export async function expireWishes(env: Env, now: number) {
  const rows = await env.DB.prepare('SELECT * FROM wishes WHERE expires <= ? LIMIT 100').bind(now).all<Row>()
  for (const row of rows.results) {
    const keys = fileKeys(row)
    if (keys.length) await env.DOCS.delete(keys)
    await env.DB.prepare('DELETE FROM wishes WHERE id=? AND expires <= ?').bind(row.id, now).run()
  }
}

async function input(req: Request) {
  const type = req.headers.get('content-type') || ''
  const multipart = type.startsWith('multipart/form-data;')
  const raw = await readBody(req, multipart ? 8 * 1024 * 1024 + 65536 : 65536)
  if (!raw) return fail(413, 'too_large')
  const files: File[] = []
  const fields: Record<string, unknown> = Object.create(null)
  try {
    if (multipart) {
      const form = await new Response(raw.buffer as ArrayBuffer, { headers: { 'content-type': type } }).formData()
      form.forEach((value, name) => {
        if (typeof value === 'string') fields[name] = value
        else if (name === 'file') files.push(value)
        else throw Error()
      })
    } else if (raw.length) {
      const data = JSON.parse(new TextDecoder().decode(raw))
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
      Object.assign(fields, data)
    }
    if (files.length > 3) return fail(400, 'invalid_file')
    return { fields, files }
  } catch {
    return fail(400, 'invalid_input')
  }
}

async function list(env: Env, owner: string | null, request: Request) {
  const offset = Number(new URL(request.url).searchParams.get('offset'))
  if (!Number.isSafeInteger(offset) || offset < 0) return fail(400, 'invalid_offset')
  const where = owner ? 'owner=? AND (expires IS NULL OR expires>?)' : 'expires IS NULL'
  const rows = await env.DB.prepare(
    `SELECT id,source,state,updated,revision,expires,
    substr(json_extract(payload,'$.messages[0].text'),1,96) AS title,
    json_extract(payload,'$.messages[#-1].author') AS lastAuthor
    FROM wishes WHERE ${where} ORDER BY updated DESC,id LIMIT 51 OFFSET ?`,
  )
    .bind(...(owner ? [owner, Date.now()] : []), offset)
    .all()
  return reply(200, { items: rows.results.slice(0, 50), more: rows.results.length > 50 })
}

export async function routeWishes(req: Request, env: Env, path: string): Promise<Response> {
  const { method } = req
  if (path === '/.well-known/agent-card.json') {
    const url = new URL(req.url)
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') url.protocol = 'https:'
    return agentCard(url.origin)
  }
  const admin = path.startsWith('/v1/admin/')
  const route = path.slice(admin ? '/v1/admin/wishes'.length : '/v1/wishes'.length)
  if (!admin && route === '/channels' && method === 'GET') {
    return reply(200, { email: env.WISH_MAIL_READY === '1' ? WISH_MAILBOX : null })
  }
  const rpc = !admin && route === '/a2a'
  const agent = rpc || (!admin && route === '/draft')
  const web = !admin && route === '/web'
  const importing = admin && route === '/import'
  const invite = !admin && route === '/invite'
  const auth = req.headers.get('authorization') || ''
  const match = /^\/([a-f0-9-]{36})(?:\/(confirm|reply|file\/([a-f0-9-]{36})))?$/.exec(route)
  const db = env.DB
  let owner = ''
  let row: Row | null = null
  if (admin) {
    // The feedback service token may read one wish and its attachments, so that "see picture" can be followed up.
    // Listing the mailbox, replying and everything else needs an author session.
    const readsOne = method === 'GET' && !!match && (!match[2] || !!match[3])
    const authorized =
      importing && method === 'POST'
        ? await matchesServiceToken(req, env.WISH_IMPORT_TOKEN)
        : (await isAuthor(req, env)) || (readsOne && (await matchesServiceToken(req, env.ADMIN_TOKEN)))
    if (!authorized) return fail(401, 'unauthorized')
  } else if (agent) {
    if (!/^Bearer wish_[\w-]{43}$/.test(auth)) return fail(401, 'unauthorized')
    row = await db
      .prepare('SELECT * FROM wishes WHERE grant_hash=? AND expires>?')
      .bind(await sha256Hex(auth.slice(7)), Date.now())
      .first<Row>()
    if (!row) return fail(401, 'unauthorized')
  } else if (!web) {
    const session = await authenticate(req, env)
    if (!session) return fail(401, 'unauthorized')
    owner = session.account.id
  }
  if (method === 'GET' && !route) return list(env, owner || null, req)
  if (match) {
    row = await db.prepare('SELECT * FROM wishes WHERE id=?').bind(match[1]).first<Row>()
    if (
      !row ||
      (admin ? row.expires !== null : row.owner !== owner) ||
      (row.expires !== null && row.expires <= Date.now())
    )
      return fail(404, 'not_found')
  }
  if (agent && !rpc && method === 'GET') {
    if (!row?.parent) return fail(403, 'no_context')
    const context = await db
      .prepare('SELECT payload FROM wishes WHERE id=? AND owner=? AND expires IS NULL')
      .bind(row.parent, row.owner)
      .first<{ payload: string }>()
    if (!context) return fail(404, 'not_found')
    const { state, messages }: Thread = JSON.parse(context.payload)
    return reply(200, { state, messages: messages.map(({ text, author, at }) => ({ text, author, at })) })
  }
  const thread: Thread | null = row ? JSON.parse(row.payload) : null
  if (row && thread && match && method === 'GET') {
    if (!match[2])
      return reply(200, { id: row.id, revision: row.revision, source: row.source, parent: row.parent, ...thread })
    const file = thread.messages.flatMap((m) => m.files).find((f) => f.id === match[3])
    if (!file) return fail(404, 'not_found')
    const obj = await env.DOCS.get(key(row, file))
    if (!obj) return fail(404, 'not_found')
    return new Response(obj.body, {
      headers: {
        ...CORS,
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  }
  const discard = match && !match[2] && !admin && method === 'DELETE'
  const action = discard
    ? 'discard'
    : method !== 'POST'
      ? null
      : invite
        ? 'invite'
        : agent
          ? 'draft'
          : web || importing || (!admin && !route)
            ? 'send'
            : match?.[2] === 'reply'
              ? 'reply'
              : !admin && match?.[2] === 'confirm'
                ? 'confirm'
                : null
  if (!action) return fail(404, 'not_found')
  owner = row?.owner ?? owner
  if (!admin && !discard) {
    const day = today()
    const who = web ? await ipRateKey(env, 'web', req.headers.get('cf-connecting-ip') ?? 'unknown', day) : owner
    if ((await bump(db, 'wishes:' + who, day)) > (web ? 5 : 40)) return fail(429, 'rate_limited')
  }
  if (discard && row) {
    const result = apply({ action, actor: 'reader', thread, now: Date.now() })
    if (result.Err) return fail(409, result.Err)
    const deleted = await db.prepare('DELETE FROM wishes WHERE id=? AND revision=?').bind(row.id, row.revision).run()
    if (!deleted.meta.changes) return fail(409, 'conflict')
    const keys = fileKeys(row)
    if (keys.length) await env.DOCS.delete(keys)
    return noContent()
  }
  const data = await input(req)
  if (data instanceof Response) return data
  const { fields, files } = data
  const message = rpc ? parseA2A(fields) : null
  if (message instanceof Response) return message
  if (match && Number(fields.revision) !== row?.revision) return fail(409, 'conflict')
  if ((invite || action === 'confirm' || web) && files.length) return fail(400, 'invalid_file')
  if (importing && fields.source !== 'github' && fields.source !== 'wechat') return fail(400, 'invalid_source')
  const actor = agent ? 'agent' : admin && !importing ? 'admin' : 'reader'
  const source = importing ? String(fields.source) : (row?.source ?? (web ? 'web' : invite ? 'agent' : 'app'))
  const result = await writeWish(env, {
    action,
    actor,
    owner,
    row,
    source,
    importing,
    files,
    fields: message ? { text: message.text } : fields,
  })
  if (!message || !result.ok) return result
  return a2aResult(message.id, row!.id)
}

// Only the email event can create records with source=email. HTTP callers cannot
// select this source, even with the scheduled collector's import credential.
export function deliverEmail(env: Env, externalId: string, text: string, files: File[], contact = '') {
  return writeWish(env, {
    action: 'send',
    actor: 'reader',
    owner: '',
    row: null,
    source: 'email',
    importing: true,
    fields: { externalId, text, contact },
    files,
  })
}

async function publishCanonicalWishFeedback(
  env: Env,
  input: { wishId: string; text: string; source: string; contact?: string; createdAt: number },
) {
  try {
    const record = await createFeedbackRecord(env.DB, {
      kind: 'wish',
      text: input.text,
      contact: input.contact,
      source: input.source,
      priority: 'p2',
      wishId: input.wishId,
      createdAt: input.createdAt,
    })
    // Email already has its own attachment-preserving forward. App and Agent
    // wishes need the same mailbox notification as ordinary feedback.
    if (input.source !== 'email') {
      await notifyCreatedFeedback(env, {
        kind: 'wish',
        text: input.text,
        contact: input.contact,
        source: input.source,
        priority: 'p2',
        wishId: input.wishId,
        id: record.id,
        createdAt: record.createdAt,
      })
    }
  } catch (error) {
    // The wish itself is already durable. A projection failure must not make
    // the reader resend and create a duplicate wish.
    console.warn('canonical wish feedback failed', error instanceof Error ? error.message : String(error))
  }
}

type Write = {
  action: string
  actor: string
  owner: string
  row: Row | null
  source: string
  importing: boolean
  fields: Record<string, unknown>
  files: File[]
}
async function writeWish(env: Env, { action, actor, owner, row, source, importing, fields, files }: Write) {
  const db = env.DB
  const thread: Thread | null = row ? JSON.parse(row.payload) : null
  const invite = action === 'invite'
  let id: string = row?.id ?? crypto.randomUUID()
  if (importing) {
    if (typeof fields.externalId !== 'string' || !fields.externalId.trim() || fields.externalId.length > 512)
      return fail(400, 'invalid_source')
    const digest = await sha256Hex(source + ':' + fields.externalId)
    id = digest.slice(0, 36)
    if (await db.prepare('SELECT 1 FROM wishes WHERE id=?').bind(id).first()) return reply(200, { id, duplicate: true })
  }
  if ((!row && source === 'web') || importing) owner = 'external-' + id
  const refs = await Promise.all(
    files.map(async (f) => ({
      id: crypto.randomUUID(),
      name: f.name,
      size: f.size,
      header: Array.from(new Uint8Array(await f.slice(0, 12).arrayBuffer())),
    })),
  )
  const parentId = invite ? fields.parent : row?.parent
  let parent: Row | null = null
  if (parentId && (invite || action === 'confirm')) {
    if (typeof parentId !== 'string') return fail(400, 'invalid_input')
    parent = await db
      .prepare('SELECT * FROM wishes WHERE id=? AND owner=? AND expires IS NULL')
      .bind(parentId, owner)
      .first<Row>()
    if (!parent) return fail(404, 'not_found')
  }
  const now = Date.now()
  const result = apply({
    action,
    actor,
    thread,
    parent: parent ? JSON.parse(parent.payload) : null,
    now,
    files: refs,
    text: fields.text,
    status: fields.status,
  })
  if (!result.Ok) return fail(result.Err === 'conflict' ? 409 : 400, result.Err || 'invalid_input')
  const next = result.Ok
  const secret = invite ? 'wish_' + token() : null
  const payload = JSON.stringify(next)
  const values = [next.state, payload, now, next.expires, secret ? await sha256Hex(secret) : null]
  const stored: string[] = []
  let saved = false
  try {
    for (const [i, file] of files.entries()) {
      const k = key({ owner }, refs[i])
      await env.DOCS.put(k, await file.arrayBuffer())
      stored.push(k)
    }
    if (parent && row && action === 'confirm') {
      // Both statements run in a D1 transaction. Never publish a revoked draft or lose a concurrent reply.
      const [change] = await db.batch([
        db
          .prepare(
            'UPDATE wishes SET state=?,payload=?,updated=?,revision=revision+1 WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM wishes WHERE id=? AND revision=? AND expires>?)',
          )
          .bind(next.state, payload, now, parent.id, parent.revision, row.id, row.revision, Date.now()),
        db
          .prepare(
            'DELETE FROM wishes WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM wishes WHERE id=? AND revision=? AND payload=?)',
          )
          .bind(row.id, row.revision, parent.id, parent.revision + 1, payload),
      ])
      saved = !!change.meta.changes
      if (!saved) return fail(409, 'conflict')
      const sourceName = 'agent'
      await publishCanonicalWishFeedback(env, {
        wishId: parent.id,
        text: next.messages.map((message) => message.text).join('\n\n'),
        source: sourceName,
        createdAt: now,
      })
      return reply(201, { id: parent.id, state: next.state })
    }
    const change = row
      ? db
          .prepare(
            'UPDATE wishes SET state=?,payload=?,updated=?,expires=?,grant_hash=?,revision=revision+1 WHERE id=? AND revision=? AND (expires IS NULL OR expires>?)',
          )
          .bind(...values, id, row.revision, Date.now())
      : db
          .prepare(
            'INSERT INTO wishes(state,payload,updated,expires,grant_hash,id,owner,source,parent,revision) VALUES(?,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING',
          )
          .bind(...values, id, owner, source, parent?.id ?? null)
    saved = !!(await change.run()).meta.changes
    if (!saved) return importing ? reply(200, { id, duplicate: true }) : fail(409, 'conflict')
  } finally {
    if (!saved && stored.length) await env.DOCS.delete(stored)
  }
  if ((action === 'send' && !row || action === 'confirm' && row) && next.state === 'sent') {
    await publishCanonicalWishFeedback(env, {
      wishId: id,
      text: next.messages.map((message) => message.text).join('\n\n'),
      source: action === 'confirm' ? 'agent' : source,
      contact: typeof fields.contact === 'string' ? fields.contact : undefined,
      createdAt: now,
    })
  }
  return reply(201, { id, state: next.state, ...(secret && { secret, expires: next.expires }) })
}
