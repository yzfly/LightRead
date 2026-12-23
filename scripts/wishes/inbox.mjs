#!/usr/bin/env node
// Reading messages never opens, downloads or unpacks attachments.
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { homedir } from 'node:os'
import { join } from 'node:path'

const base = process.env.LIGHTREAD_WISH_ORIGIN || 'https://sync.jiangshu.ai'
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(base)
if (!local && base !== 'https://sync.jiangshu.ai') throw Error('Invalid inbox origin')
const dir = join(homedir(), '.config/lightread')
const file = join(dir, 'author-session.json')
const [op = 'list', id, status, version] = process.argv.slice(2)

async function auth(action, body, token) {
  const res = await fetch(base + '/v1/admin/auth/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok && !(action === 'logout' && res.status === 401)) throw Error('Author login HTTP ' + res.status)
  if (action === 'verify') return res.json()
}

if (op === 'login') {
  if (local || !process.stdin.isTTY) throw Error('Sign in from a terminal')
  const rl = createInterface({
    input: process.stdin,
    terminal: true,
    output: new Writable({
      write(_chunk, _enc, done) {
        done()
      },
    }),
  })
  try {
    process.stderr.write('作者邮箱（输入不回显） ')
    const email = (await rl.question('')).trim()
    await auth('code', { email })
    process.stderr.write('\n邮件验证码（输入不回显） ')
    const code = (await rl.question('')).trim()
    const session = await auth('verify', { email, code })
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(file, JSON.stringify(session), { mode: 0o600 })
    console.log('\n已登录，有效期至 ' + new Date(session.expires).toLocaleString())
  } finally {
    rl.close()
  }
  process.exit(0)
}
const token = local
  ? process.env.LIGHTREAD_AUTHOR_SESSION
  : JSON.parse(await readFile(file, 'utf8').catch(() => '{}')).token
if (!token) throw Error('Run node scripts/wishes/inbox.mjs login first')
if (op === 'logout') {
  await auth('logout', {}, token)
  if (!local) await unlink(file)
  process.exit(0)
}
async function request(path, body) {
  const res = await fetch(base + '/v1/admin/wishes' + path, {
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw Error('Inbox HTTP ' + res.status)
  return res.json()
}
if (op === 'list') {
  const offset = Number(id || 0)
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset')
  console.log(JSON.stringify(await request('?offset=' + offset)))
} else {
  if (!/^[a-f0-9-]{36}$/.test(id || '')) throw Error('Missing wish ID')
  const path = '/' + id
  if (op === 'get') console.log(JSON.stringify(await request(path)))
  else if (
    op === 'reply' &&
    process.argv[6] === '--send' &&
    ['more', 'planned', 'done'].includes(status) &&
    Number.isInteger(Number(version))
  ) {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    console.log(
      JSON.stringify(
        await request(path + '/reply', { text: Buffer.concat(chunks).toString(), status, revision: Number(version) }),
      ),
    )
  } else throw Error('Use list [offset], get ID or reply ID more|planned|done REVISION --send < reply.txt')
}
