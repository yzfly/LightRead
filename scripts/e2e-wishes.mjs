// Runs only against local workerd, never the live sync service.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const persist = mkdtempSync(join(tmpdir(), 'lr-wish-'))
const api = 'http://127.0.0.1:18761'
const app = 'http://127.0.0.1:18762'
const admin = randomUUID()
const importer = randomUUID()
const author = 'author@example.com'
const args = ['-c', 'sync-server/wrangler.jsonc', '--persist-to', persist]
const children = []
function start(bin, argv) {
  children.push(spawn('node_modules/.bin/' + bin, argv, { detached: true, stdio: 'ignore' }))
}
async function ready(url) {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw Error('Timeout ' + url)
}
let browser, website
try {
  execFileSync(
    'node_modules/.bin/wrangler',
    ['d1', 'execute', 'lightread-sync', '--local', ...args, '--file', 'sync-server/schema.sql'],
    { stdio: 'ignore' },
  )
  start('wrangler', [
    'dev',
    ...args,
    '--port',
    '18761',
    '--ip',
    '127.0.0.1',
    '--var',
    'DEV_EXPOSE_CODE:1',
    '--var',
    'ADMIN_TOKEN:' + admin,
    '--var',
    'WISH_IMPORT_TOKEN:' + importer,
    '--var',
    'AUTHOR_EMAIL:' + author,
  ])
  start('vite', ['preview', '--host', '127.0.0.1', '--port', '18762', '--strictPort'])
  await Promise.all([ready(api + '/health'), ready(app)])
  browser = await chromium.launch()
  const mobile = process.env.TAURI_ENV_PLATFORM === 'android'
  async function localPage(options) {
    const page = await browser.newPage({ ...options, serviceWorkers: 'block' })
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      return url.hostname === '127.0.0.1' ? route.continue() : route.abort()
    })
    return page
  }
  const p = await localPage({
    locale: 'zh-CN',
    viewport: mobile ? { width: 390, height: 844 } : { width: 1240, height: 850 },
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(9000)
  await p.addInitScript((api) => {
    localStorage.setItem('lightread-sync-api', api)
    localStorage.setItem('lightread-settings', JSON.stringify({ version: 14, language: 'zh' }))
  }, api)
  await p.goto(app + '/#/settings')
  if (mobile) await p.locator('.pl-account').click()
  await p.getByRole('textbox', { name: /邮箱/ }).first().fill('reader@example.com')
  const code = p.waitForResponse((r) => r.url().endsWith('/v1/auth/code'))
  await p.getByRole('button', { name: '发送验证码' }).click()
  await p.getByRole('textbox', { name: /验证码/ }).fill((await (await code).json()).devCode)
  await p.locator('.conn-card', { hasText: 'reader@example.com' }).waitFor()
  if (mobile) await p.locator('.pl-back').click()
  // App: 许愿箱收在「反馈与许愿」面板里; 桌面和网页版是单独的入口
  if (mobile && !(await p.locator('.wish-row:visible').count())) await p.locator('.feedback-row').click()
  await p.locator('.wish-row:visible').click()
  const box = p.getByRole('dialog', { name: '许愿箱' })
  const shot = async (name) => {
    if (process.env.WISH_SCREENSHOTS)
      await box.screenshot({
        path: process.env.WISH_SCREENSHOTS + '/' + (mobile ? 'mobile' : 'desktop') + '-' + name + '.png',
        animations: 'disabled',
      })
  }
  await box.locator('textarea').fill('还没写完的愿望')
  await box.getByText('请 Agent 起草').click()
  const prompt = await box.locator('textarea[readonly]').inputValue()
  const env = { ...process.env, LIGHTREAD_WISH_ORIGIN: api, LIGHTREAD_WISH_TOKEN: prompt.match(/wish_[\w-]{43}/)[0] }
  const saved = JSON.parse(
    execFileSync('node', ['scripts/wishes/agent.mjs', 'draft', 'public/icon-192.png'], { input: 'Agent 报告', env }),
  )
  assert.equal(saved.state, 'draft')
  await box.getByText('刷新').click()
  await box.getByText('Agent 报告').waitFor()
  await shot('draft')
  await box.locator('textarea').fill('已核对的读者反馈')
  await box.getByText('确认投递').click()
  await box.getByText('已核对的读者反馈', { exact: true }).waitFor()
  console.log('PASS login → invite → CLI with PNG → edit → submit')
  const a = await localPage()
  a.setDefaultTimeout(10000)
  a.on('pageerror', (e) => errors.push(e.message))
  await a.goto(api + '/admin')
  await a.fill('#gate-email', 'reader@example.com')
  await a.click('#send-code')
  await a.getByText('仅限作者邮箱登录。', { exact: true }).waitFor()
  await a.fill('#gate-email', author)
  const authCode = a.waitForResponse((r) => r.url().endsWith('/v1/admin/auth/code'))
  await a.click('#send-code')
  const sentCode = await authCode
  assert.equal(sentCode.status(), 200)
  await a.fill('#gate-code', (await sentCode.json()).devCode)
  const verified = a.waitForResponse((r) => r.url().endsWith('/v1/admin/auth/verify'))
  await a.click('#sign-in')
  const authorSession = await (await verified).json()
  console.log('PASS author-only email verification')
  await a.locator('#wish-list summary').click()
  await a.locator('#wish-list textarea').fill('请提供复现步骤')
  await a.getByText('发送回复').click()
  await a.locator('#wish-list summary', { hasText: '待补充' }).waitFor()
  await box.getByText('我的愿望').click()
  assert.equal(await box.locator('textarea').inputValue(), '还没写完的愿望')
  console.log('PASS unfinished wish survives agent draft and thread switching')
  await box.locator('.row', { hasText: '待补充' }).click()
  await box.getByText('请提供复现步骤').waitFor()
  await shot('reply')
  await box.locator('textarea').fill('打开第三页')
  await box.getByText('回复', { exact: true }).click()
  await box.getByText('打开第三页').waitFor()
  await a.reload()
  await a.locator('#wish-list summary').click()
  await a.locator('#wish-list .fb-text', { hasText: '打开第三页' }).waitFor()
  console.log('PASS developer inbox → reply → reader follow-up → developer inbox')
  const r = await p.evaluate(async (api) => {
    const token = JSON.parse(localStorage.getItem('lightread-account')).token
    return (
      await fetch(api + '/v1/wishes/invite', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
    ).json()
  }, api)
  env.LIGHTREAD_WISH_TOKEN = r.secret
  const input = [
    ['initialize', {}],
    ['tools/list', {}],
    ['tools/call', { name: 'lightread_draft', arguments: { text: 'MCP 草稿' } }],
  ]
    .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', method, id, params }))
    .join('\n')
  const rpc = execFileSync('node', ['scripts/wishes/agent.mjs', 'mcp'], { env, input })
    .toString()
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
  assert.equal(JSON.parse(rpc[2].result.content[0].text).id, r.id)
  console.log('PASS MCP stdio → Rust')
  await box.getByText('授权 Agent 读本条文字并起草回复').click()
  const follow = await box.locator('textarea[readonly]').inputValue()
  env.LIGHTREAD_WISH_TOKEN = follow.match(/wish_[\w-]{43}/)[0]
  const context = JSON.parse(execFileSync('node', ['scripts/wishes/agent.mjs', 'context'], { env }))
  assert.equal(context.messages.at(-1).text, '打开第三页')
  const msg = {
    jsonrpc: '2.0',
    id: 'a2a',
    method: 'message/send',
    params: {
      message: {
        kind: 'message',
        role: 'user',
        messageId: randomUUID(),
        parts: [{ kind: 'text', text: '补充测试结果' }],
      },
    },
  }
  const card = await (await fetch(api + '/.well-known/agent-card.json')).json()
  // Local Wrangler can advertise the live hostname. Restrict test calls to loopback.
  assert.equal(new URL(card.url).pathname, '/v1/wishes/a2a')
  const res = await fetch(api + new URL(card.url).pathname, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: 'Bearer ' + env.LIGHTREAD_WISH_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(msg),
  })
  const result = await res.json()
  assert.equal(result.result?.role, 'agent', JSON.stringify([res.status, result.error]))
  await box.getByText('刷新').click()
  await box.getByText('确认投递').click()
  await box.getByText('补充测试结果', { exact: true }).waitFor()
  await a.reload()
  await a.locator('#wish-list summary', { hasText: '已核对的读者反馈' }).click()
  await a.locator('#wish-list .fb-text', { hasText: '补充测试结果' }).waitFor()
  console.log('PASS scoped follow-up context → A2A → reader approval → original thread')
  process.env.LIGHTREAD_WISH_ORIGIN = api
  process.env.LIGHTREAD_WISH_IMPORT_TOKEN = importer
  process.env.LIGHTREAD_AUTHOR_SESSION = authorSession.token
  const latest = JSON.parse(execFileSync('node', ['scripts/wishes/inbox.mjs', 'get', saved.id]))
  execFileSync('node', ['scripts/wishes/inbox.mjs', 'reply', saved.id, 'done', String(latest.revision), '--send'], {
    input: '已根据反馈修复，请验证',
  })
  await box.getByText('刷新').click()
  await box.getByText('已根据反馈修复，请验证').waitFor()
  await box.getByText('已处理', { exact: true }).waitFor()
  console.log('PASS maintainer CLI → resolved status → reader')
  const { importIssue } = await import('./wishes/collect.mjs')
  const mailbox = 'lightread@inbox.jiangshu.ai'
  const mail = async (to, messageId, file = 'evidence.zip') => {
    const body = [
      'From: reader@example.com',
      'To: ' + mailbox,
      'Message-ID: <' + messageId + '@example.com>',
      'Subject: =?UTF-8?B?' + Buffer.from('测试邮件').toString('base64') + '?=',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=lr-boundary',
      '',
      '--lr-boundary',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '来自邮件的反馈',
      '--lr-boundary',
      'Content-Type: application/zip',
      'Content-Disposition: attachment; filename="' + file + '"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from([80, 75, 5, 6, ...new Array(18).fill(0)]).toString('base64'),
      '--lr-boundary--',
      '',
    ].join('\r\n')
    const query = new URLSearchParams({ from: 'reader@example.com', to })
    const res = await fetch(api + '/cdn-cgi/handler/email?' + query, {
      method: 'POST',
      redirect: 'error',
      body,
      headers: { 'content-type': 'message/rfc822' },
    })
    const result = await res.text()
    if (to !== mailbox || file !== 'evidence.zip') {
      assert.equal(res.status, 400, result)
      assert.match(result, to !== mailbox ? /Unknown recipient/ : /Check message and attachments/)
    } else assert.equal(res.status, 200, result)
  }
  await mail('other@inbox.jiangshu.ai', 'wrong-recipient')
  await mail(mailbox, 'wrong-file', 'misleading.png')
  await mail(mailbox, 'test-1')
  await mail(mailbox, 'test-1')
  if (process.env.WISH_PUBLIC_ISSUE) {
    const actual = JSON.parse(await readFile(process.env.WISH_PUBLIC_ISSUE, 'utf8'))
    const saved = await importIssue(actual)
    assert.ok(saved.id)
    console.log('PASS public issue #' + actual.number + ' → local inbox')
  }
  await importIssue({ number: 123, title: '公开建议', body: '请支持书架分类' })
  execFileSync('node', ['scripts/wishes/collect.mjs', 'wechat', 'case-one'], { input: '微信群转交' })
  await a.reload()
  await a.locator('#wish-list summary', { hasText: '测试邮件' }).click()
  await a.getByText(/下载 evidence.zip/).waitFor()
  await a.locator('#wish-list .fb-text', { hasText: '来自邮件的反馈' }).waitFor()
  assert.equal(await a.locator('#wish-list summary', { hasText: '测试邮件' }).count(), 1)
  await a.locator('#wish-list summary', { hasText: '公开建议' }).waitFor()
  await a.locator('#wish-list summary', { hasText: '微信群转交' }).waitFor()
  console.log(
    'PASS MIME email event + ZIP, deduplication, wrong recipient and file rejection, GitHub and WeChat imports → live local admin UI',
  )

  const site = await localPage()
  site.on('pageerror', (e) => errors.push(e.message))
  const html = await readFile('site-dist/feedback/index.html', 'utf8')
  website = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html.replace('https://sync.jiangshu.ai', api))
  })
  await new Promise((resolve) => website.listen(0, '127.0.0.1', resolve))
  await site.goto('http://127.0.0.1:' + website.address().port + '/feedback/#text=' + encodeURIComponent('网页投递'))
  await site.locator('details summary').click()
  await site.locator('#mail').waitFor()
  assert.equal(await site.locator('#mail a').getAttribute('href'), 'mailto:' + mailbox)
  assert.equal(await site.locator('textarea').inputValue(), '网页投递')
  await site.getByText('投递愿望', { exact: true }).click()
  await site.locator('output', { hasText: '已收到' }).waitFor({ timeout: 8000 })
  await a.reload()
  await a.locator('#wish-list summary', { hasText: '网页投递' }).waitFor()
  console.log('PASS website with fragment prefill → anonymous submit → developer inbox')
  const logout = a.waitForResponse((r) => r.url().endsWith('/v1/admin/auth/logout'))
  await a.click('#logout')
  assert.equal((await logout).status(), 204)
  await a.reload()
  await a.locator('#gate-email').waitFor()
  assert.equal(await a.locator('#wish-list summary').count(), 0)
  assert.deepEqual(errors, [])
} finally {
  website?.close()
  await browser?.close()
  for (const child of children) {
    try {
      process.kill(-child.pid)
    } catch {}
  }
  rmSync(persist, { recursive: true, force: true })
}
