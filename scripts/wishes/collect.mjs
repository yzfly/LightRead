#!/usr/bin/env node
// One-way import. Never post to GitHub, send mail, or execute attachment contents.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const run = promisify(execFile)
const api = process.env.LIGHTREAD_WISH_ORIGIN || 'https://sync.jiangshu.ai'
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(api)
if (!local && api !== 'https://sync.jiangshu.ai') throw Error('Unknown inbox')
async function submit(source, externalId, text) {
  const token =
    process.env.LIGHTREAD_WISH_IMPORT_TOKEN ||
    (!local && (await readFile(join(homedir(), '.config/lightread/wish-import-token'), 'utf8')).trim())
  if (!token || !externalId) throw Error('Missing import credential or source ID')
  const body = new FormData()
  body.set('source', source)
  body.set('externalId', externalId)
  body.set('text', text.length > 4000 ? text.slice(0, 3960) + '\n[正文过长，余下内容请查看原渠道]' : text)
  const r = await fetch(api + '/v1/admin/wishes/import', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token },
    redirect: 'error',
    body,
    signal: AbortSignal.timeout(60000),
  })
  if (!r.ok) throw Error('Import ' + source + ' failed HTTP ' + r.status)
  return r.json()
}
export function importIssue(issue) {
  if (!Number.isSafeInteger(issue.number) || issue.number < 1) throw Error('Invalid issue')
  const url = 'https://github.com/yzfly/LightRead/issues/' + issue.number
  return submit('github', String(issue.number), url + '\n' + issue.title + '\n' + (issue.body || ''))
}
async function collect(mode) {
  if (mode === 'wechat') {
    const id = process.argv[3]
    if (!id) throw Error('Supply a stable local reference and pipe approved text to stdin')
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    await submit(mode, id, Buffer.concat(chunks).toString())
    return
  }
  if (mode === 'github') {
    const { stdout } = await run(
      'gh',
      [
        'issue',
        'list',
        '--repo',
        'yzfly/LightRead',
        '--state',
        'open',
        '--limit',
        '100',
        '--json',
        'number,title,body',
      ],
      { maxBuffer: 8 * 1024 * 1024 },
    )
    for (const issue of JSON.parse(stdout)) await importIssue(issue)
    return
  }
  throw Error('Expected github or wechat')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  collect(process.argv[2]).catch(() => {
    console.error('Wish import failed. Check provider access and inbox service.')
    process.exitCode = 1
  })
}
