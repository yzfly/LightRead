// 诊断日志纯函数与 wasm 崩溃判定。运行: npm run test:diagnostics
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RingBuffer, bundleName, feedbackUrl, formatLine, makeLine, redact } from '../src/services/diagnosticsCore.ts'
import { isWasmCrash } from '../src/services/wasmCrash.ts'

test('redact removes secrets, identity and book file names', () => {
  const cases = [
    ['Authorization: Bearer abcdefghijkl123', 'abcdefghijkl123'],
    ['{"apiKey":"topsecretvalue"}', 'topsecretvalue'],
    ['x-api-key=doubao-key-1234', 'doubao-key-1234'],
    ['key sk-abcDEF123456789', 'sk-abcDEF123456789'],
    ['GET https://sync.example.com/v1?token=abc123&x=1', 'abc123'],
    ['webdav://alice:hunter22@dav.example.com/x', 'hunter22'],
    ['mail me at reader@example.com please', 'reader@example.com'],
    ['C:\\Users\\张三\\AppData\\Roaming\\x', '张三'],
    ['/home/alice/.config/x', 'alice'],
    ['/Users/alice/Library/x', 'alice'],
    ['open C:\\data\\books\\abc-123\\我的秘密日记.pdf', '我的秘密日记'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abcdefghij', 'eyJhbGci'],
  ]
  for (const [input, secret] of cases) assert.ok(!redact(input).includes(secret), `${input} -> ${redact(input)}`)
})

test('redact keeps what diagnosis needs', () => {
  const crash = 'RuntimeError: Aborted(native code called abort()) at http://tauri.localhost/assets/pdfium-a1b2.js:2:822'
  assert.equal(redact(crash), crash)
  assert.equal(redact('open crashed size=75000KB heap=512MB'), 'open crashed size=75000KB heap=512MB')
  assert.match(redact('GET https://api.minimax.cn/v1/t2a_v2?GroupId=1'), /api\.minimax\.cn\/v1\/t2a_v2/)
})

test('makeLine redacts, keeps Error type and stack, and caps length', () => {
  const e = new Error('failed for reader@example.com')
  const line = makeLine('error', 'pdf', ['open', e], new Date('2026-11-06T00:00:00Z'))
  assert.match(line.message, /^open Error: failed for <email>/)
  assert.match(line.message, /test-diagnostics/)
  assert.ok(makeLine('info', 'x', ['a'.repeat(9000)]).message.length < 4100)
  assert.equal(formatLine({ at: 'T', level: 'warn', area: 'x', message: 'm' }), 'T WARN  [x] m')
  const circular = {}
  circular.self = circular
  assert.ok(makeLine('info', 'x', [circular]).message.length > 0)
})

test('ring buffer keeps the newest entries', () => {
  const ring = new RingBuffer(2)
  for (const v of [1, 2, 3]) ring.push(v)
  assert.deepEqual(ring.toArray(), [2, 3])
})

test('feedback link carries version only and bundle name is stable', () => {
  const url = new URL(feedbackUrl({ version: '2.7.1', platform: 'Windows App', userAgent: 'secret-ua', webview: '156' }))
  assert.equal(url.pathname, '/yzfly/LightRead/issues/new')
  assert.equal(url.searchParams.get('template'), 'bug-report.yml')
  assert.equal(url.searchParams.get('version'), '2.7.1 · Windows App · WebView 156')
  assert.ok(!url.href.includes('secret-ua'))
  assert.equal(bundleName('2.7.1', new Date('2026-11-06T01:02:03Z')), 'lightread-diagnostics-2.7.1-20261106-010203.zip')
})

test('isWasmCrash recognizes engine crashes only', () => {
  assert.ok(isWasmCrash(new WebAssembly.RuntimeError('memory access out of bounds')))
  assert.ok(isWasmCrash(new Error('Aborted(native code called abort())')))
  assert.ok(isWasmCrash(new Error('memory access out of bounds')))
  assert.ok(!isWasmCrash(new Error('PDFium load failed (3)')))
  assert.ok(!isWasmCrash(new RangeError('offset is out of bounds')))
  assert.ok(!isWasmCrash(null))
})

test('feature lines carry codes and numbers only, never what a reader reads or types', async () => {
  const { code, errorCode, fieldText, logged, serviceName, setFeatureLogSink } = await import('../src/services/featureLog.ts')
  assert.equal(code('com.samsung.SMT/3.1'), 'com.samsung.SMT/3.1')
  for (const text of ['三体', 'War and Peace', '我的 书.epub', 'x'.repeat(61)]) assert.equal(code(text), 'other')
  assert.equal(fieldText({ a: 1.234, b: true, c: undefined, d: '', e: 'ok', f: NaN }), 'a=1.23 b=true e=ok')
  assert.equal(errorCode(new Error('cloud_tts:network:https://private.example/x')), 'cloud_tts:network')
  assert.equal(errorCode(new Error('GET /三体.epub → HTTP 503')), 'http_503')
  assert.equal(errorCode(new DOMException('x', 'AbortError')), 'cancelled')
  assert.equal(errorCode(new TypeError('cannot open 三体')), 'TypeError')
  assert.equal(serviceName('https://dashscope.aliyuncs.com/v1'), 'aliyuncs.com')
  assert.equal(serviceName('https://ai.my-company.example/v1'), 'custom')
  assert.equal(serviceName('http://192.168.1.9:11434'), 'local')
  assert.equal(serviceName('https://evil-openai.com'), 'custom')
  const lines = []
  setFeatureLogSink((level, area, message) => lines.push(`${level} ${area} ${message}`))
  assert.equal(await logged('import', 'book', { format: 'epub' }, async () => 7, n => ({ n })), 7)
  await assert.rejects(logged('import', 'book', { format: 'pdf' }, async () => { throw new Error('《三体》 is broken') }), /三体/)
  setFeatureLogSink(null)
  assert.match(lines[0], /^info import book format=epub ms=\d+ outcome=ok n=7$/)
  assert.match(lines[1], /^warn import book format=pdf ms=\d+ outcome=failed error=Error$/)
})

test('a listening session is summed up: pauses, stalls, retries', async () => {
  const { setFeatureLogSink } = await import('../src/services/featureLog.ts')
  const { ListenStats } = await import('../src/services/listenStats.ts')
  const lines = [], real = performance.now
  let now = 0
  performance.now = () => now
  setFeatureLogSink((_l, area, message) => lines.push(`${area} ${message}`))
  try {
    const s = new ListenStats({ chosen: 'system', rate: 1 })
    s.engine('system'); s.wait(true)
    now = 500; s.wait(false); s.sentence()
    now = 3000; s.sentenceDone(); now = 3900; s.sentence()
    now = 5000; s.sentenceDone(); s.paused(); now = 60000; s.sentence() // a pause by the reader is not a gap
    now = 61000; s.wait(true); now = 68000; s.wait(false)
    s.retry(new Error('cloud_tts:network:x')); s.retry(new Error('cloud_tts:network:y'))
    s.end(); s.end()
  } finally { performance.now = real; setFeatureLogSink(null) }
  assert.deepEqual(lines, ['listen session engine=system chosen=system rate=1 seconds=68 first=500 sentences=3 gapMid=900 gapMax=900 stalls=1 stallMax=7000 stallTotal=7000 retries=cloud_tts:network:2 outcome=stopped'])
})

test('the bundle carries listed settings only, and the digest reads phone and engine from it', async () => {
  const { diagnosticSettings } = await import('../src/services/diagnosticsCore.ts')
  const out = diagnosticSettings({ ttsEngine: 'cloud', mimoApiKey: 'sk-secret', aiBaseUrl: 'https://x', reader: { theme: 'paper', fontSize: 18, fontFamily: '我的字体' }, language: '自定义 文字' })
  assert.deepEqual(out, { ttsEngine: 'cloud', 'reader.theme': 'paper', 'reader.fontSize': 18 })
  assert.deepEqual(diagnosticSettings(null), {})
  const { zipSync, strToU8 } = await import('fflate')
  const { digestDevice, digestTable } = await import('./feedback-devices.mjs')
  const device = digestDevice(zipSync({
    'system.json': strToU8(JSON.stringify({ userAgent: 'Mozilla/5.0 (Linux; Android 12; SM-X1 Build/A; wv)', speechEngine: 'com.samsung.SMT/3.1' })),
    'logs/lightread.log': strToU8('[2026-12-27][09:00:00][INFO][ui] [listen] session engine=system gapMid=1800 outcome=stopped\n[2026-12-27][09:01:00][WARN][ui] [sync] run via=webdav ms=9 outcome=failed error=http_503\n'),
  }))
  assert.equal(device.summary, 'SM-X1 / Android 12 · com.samsung.SMT/3.1 · engine=system gapMid=1800 outcome=stopped · sync run http_503 ×1')
  assert.match(digestTable([{ id: 'abcdef1234', device }]), /\| SM-X1 \/ Android 12 \| com\.samsung\.SMT\/3\.1 \| abcdef12 \| sync run http_503 \|/)
  assert.equal(digestDevice(new Uint8Array([1, 2])), null)
})

test('failed imports no longer write the file name, which is usually the book title', async () => {
  const { readFileSync } = await import('node:fs')
  assert.doesNotMatch(readFileSync('src/services/importer.ts', 'utf8'), /console\.\w+\([^)]*(?:file|item)\.name/)
})
