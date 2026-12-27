// Reads the log bundle of a feedback report: which phone, which speech engine, and what went wrong.
import { strFromU8, unzipSync } from 'fflate'

const field = (line, name) => new RegExp(`\\b${name}=(\\S+)`).exec(line)?.[1]

export function digestDevice(zip) {
  let files
  try { files = unzipSync(new Uint8Array(zip)) } catch { return null }
  let system = {}
  try { system = JSON.parse(strFromU8(files['system.json'])) } catch { /* damaged or very old */ }
  const ua = system.userAgent ?? ''
  const android = /Android ([\d.]+); (.+?)(?: Build\/|[;)])/.exec(ua)
  const phone = android ? `${android[2]} / Android ${android[1]}` : system.platform ?? 'unknown'
  const log = files['logs/lightread.log'] ?? files['logs/session.log']
  const lines = log ? strFromU8(log).split('\n') : []
  const sessions = lines.filter(l => l.includes('[listen] session '))
  const failed = {}
  for (const l of lines) {
    if (!/outcome=(failed|error)/.test(l)) continue
    const what = `${/\[([\w-]+)\] (\w+) /.exec(l.slice(l.lastIndexOf('[ui]') + 1))?.slice(1).join(' ') ?? '?'} ${field(l, 'error') ?? ''}`.trim()
    failed[what] = (failed[what] ?? 0) + 1
  }
  const last = sessions.at(-1)
  const speech = system.speechEngine || (last && field(last, 'systemEngine')) || ''
  const listen = last && ['engine', 'service', 'first', 'gapMid', 'gapMax', 'stalls', 'stallMax', 'retries', 'outcome']
    .flatMap(k => field(last, k) ? [`${k}=${field(last, k)}`] : []).join(' ')
  const errors = Object.entries(failed).map(([k, n]) => `${k} ×${n}`).join(', ')
  return { phone, speech, sessions: sessions.length, failed, summary: [phone, speech, listen, errors].filter(Boolean).join(' · ') }
}

export function digestTable(items) {
  const rows = new Map()
  for (const { device, id } of items) {
    if (!device) continue
    const key = `${device.phone} | ${device.speech || '-'}`
    const row = rows.get(key) ?? { ids: [], failed: new Set() }
    row.ids.push(id.slice(0, 8))
    for (const what of Object.keys(device.failed)) row.failed.add(what)
    rows.set(key, row)
  }
  if (!rows.size) return ''
  return ['## 机型与语音引擎\n', '| 机型 | 语音引擎 | 反馈 | 失败的操作 |', '|---|---|---|---|',
    ...[...rows].sort((a, b) => b[1].ids.length - a[1].ids.length)
      .map(([key, r]) => `| ${key} | ${r.ids.join(' ')} | ${[...r.failed].join(', ') || '-'} |`)].join('\n') + '\n'
}
