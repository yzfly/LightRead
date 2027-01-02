// Book translation through the reader's own AI service (issue #53), in the browser with a mocked OpenAI-compatible endpoint.
//   E2E_BASE=http://localhost:<port> node scripts/e2e-book-translate-api.mjs              (desktop UI, vite dev)
//   E2E_MOBILE=1 E2E_BASE=http://localhost:<port> node scripts/e2e-book-translate-api.mjs  (LIGHTREAD_UI=mobile vite dev)
// Nothing is sent before the reader agrees to the host -> formatting comes back -> a wrong key pauses without blaming
// paragraphs -> retry continues -> whole book asks first -> after a reload nothing is paid for twice -> another host asks again.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const out = process.env.E2E_OUT || `/tmp/lightread-book-translate-api-${mobile ? 'app' : 'desktop'}`
await mkdir(out, { recursive: true })
const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...(mobile ? { viewport: { width: 392, height: 850 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 860 } }),
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) {
    localStorage.setItem('lightread-settings', JSON.stringify({
      version: 14, language: 'zh', aiProvider: 'custom', aiBaseUrl: 'https://qa-ai.test/v1', aiModel: 'demo', aiApiKey: 'test-only', bookTranslatePrompt: 'QA instruction',
    }))
  }
})
const sent = []
let status = 200
let running = 0
let most = 0
await ctx.route(/https:\/\/(qa-ai|other-ai)\.test\//, async route => {
  const body = route.request().postDataJSON()
  const source = /<source>\n([\s\S]*)\n<\/source>/.exec(body.messages[1].content)[1]
  sent.push({ host: new URL(route.request().url()).host, source, system: body.messages[0].content, status })
  most = Math.max(most, ++running)
  await new Promise(r => setTimeout(r, 60))
  running--
  const headers = { 'access-control-allow-origin': '*' }
  if (status !== 200) return route.fulfill({ status, headers, body: '{"error":{"message":"bad key"}}' })
  const content = `〔译〕${source.toUpperCase()}`
  await route.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n` })
})
const p = await ctx.newPage()
p.setDefaultTimeout(15000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const step = async (name, fn) => {
  try { await fn() } catch (e) {
    await p.screenshot({ path: `${out}/failed.png` }).catch(() => {})
    console.log(`FAIL ${name}; page errors:`, errors)
    throw e
  }
  console.log(`PASS ${name}`)
}
const pop = () => p.locator('.settings-pop')
const openPanel = async () => {
  if (await pop().count()) return
  if (mobile) {
    if (!(await p.locator('footer.bar.bottom:not(.hidden)').count())) { await p.touchscreen.tap(196, 425); await p.touchscreen.tap(196, 425) }
    await p.locator('.dock button', { hasText: '排版' }).click()
    await p.getByRole('tab', { name: '页面', exact: true }).click()
  } else {
    if (await p.locator('.bar.top.hidden').count()) { await p.mouse.move(640, 2); await p.waitForTimeout(300) }
    await p.locator('button[title="排版设置"]').first().click()
  }
  await pop().waitFor()
}
const doc = 'document.querySelector("foliate-view").renderer.getContents()[0].doc'
const waitReader = () => p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelectorAll('p').length > 5)
const setView = name => pop().getByRole('group', { name: '翻译', exact: true }).getByRole('button', { name, exact: true }).click()
const row = () => pop().locator('.tp-portrait').filter({ hasText: '整本翻译' }).first()
const dialog = () => p.getByRole('dialog').filter({ hasText: 'qa-ai.test' }).filter({ hasNot: p.locator('.tp-portrait') })
const para = (ch, i) => `${ch}.${i} When *Elizabeth* walked to **Netherfield** she met [Mr. Darcy](#darcy) by the gate. It was a fine morning.`
const book = [[1, 40], [2, 30]].map(([ch, n]) => `# Chapter ${ch}\n\n${Array.from({ length: n }, (_, i) => para(ch, i + 1)).join('\n\n')}`).join('\n\n')

try {
  await step('nothing is sent before the reader agrees to the service', async () => {
    await p.goto(base + '/#/library')
    await p.setInputFiles('input[type=file][multiple]', { name: 'Translate API.md', mimeType: 'text/markdown', buffer: Buffer.from(book) })
    await p.locator('.book-card').filter({ hasText: 'Translate API' }).click()
    await waitReader()
    await p.waitForTimeout(500)
    await openPanel()
    await setView('双语对照')
    await pop().getByRole('button', { name: '用 AI 服务', exact: true }).click()
    await dialog().waitFor()
    await p.screenshot({ path: `${out}/consent.png` })
    await dialog().getByRole('button', { name: '取消', exact: true }).click()
    await p.waitForTimeout(300)
    assert.equal(sent.length, 0)
  })
  await step('after agreeing: translated with formatting, several paragraphs at once, custom instruction sent', async () => {
    await openPanel()
    await pop().getByRole('button', { name: '用 AI 服务', exact: true }).click()
    await dialog().getByRole('button', { name: '同意', exact: true }).click()
    await p.waitForFunction(`${doc}.querySelectorAll('.lr-bilingual:not([data-pending])').length >= 6`)
    const html = await p.evaluate(`[...${doc}.querySelectorAll('.lr-bilingual')].find(s => s.textContent.includes('ELIZABETH')).innerHTML`)
    assert.match(html, /<em[^>]*>ELIZABETH<\/em> WALKED TO <strong[^>]*>NETHERFIELD<\/strong>/)
    assert.match(sent[0].system, /^QA instruction\n/)
    assert.ok(most > 1 && most <= 4, `requests at once: ${most}`)
    await openPanel()
    await pop().getByText('qa-ai.test（demo）', { exact: false }).waitFor()
    await p.screenshot({ path: `${out}/panel.png` })
  })
  await step('whole book asks first, declining leaves it unstarted', async () => {
    await p.waitForFunction(n => n, true)
    await openPanel()
    await row().getByRole('button', { name: '开始', exact: true }).click()
    await dialog().waitFor()
    await p.screenshot({ path: `${out}/run-confirm.png` })
    const before = sent.filter(s => s.source.startsWith('2.')).length
    await dialog().getByRole('button', { name: '取消', exact: true }).click()
    await p.waitForTimeout(400)
    assert.equal(sent.filter(s => s.source.startsWith('2.')).length, before)
    await openPanel()
    await row().getByRole('button', { name: '开始', exact: true }).waitFor()
  })
  await step('a rejected key pauses the book, says why, and blames no paragraph; retry finishes it', async () => {
    status = 401
    await row().getByRole('button', { name: '开始', exact: true }).click()
    await dialog().getByRole('button', { name: '开始', exact: true }).click()
    await openPanel()
    await pop().getByText('翻译已停下', { exact: false }).waitFor()
    const rejected = sent.filter(s => s.status === 401).length
    assert.ok(rejected >= 1 && rejected <= 4, `requests with a bad key: ${rejected}`)
    assert.equal(await p.evaluate(`${doc}.querySelectorAll('.lr-bilingual[data-failed]').length`), 0)
    await p.screenshot({ path: `${out}/halted.png` })
    status = 200
    await pop().getByRole('button', { name: '重试', exact: true }).click()
    await p.waitForFunction(() => document.querySelector('.settings-pop')?.textContent?.includes('整本已译完'), null, { timeout: 40000 })
    const paid = sent.filter(s => s.status === 200).map(s => s.source)
    assert.equal(new Set(paid).size, paid.length, 'no paragraph paid for twice')
    assert.ok(paid.length >= 70)
  })
  await step('after a reload everything comes from this device', async () => {
    await p.waitForTimeout(1800)
    const n = sent.length
    await p.reload()
    await waitReader()
    await p.waitForFunction(`${doc}.querySelectorAll('.lr-bilingual:not([data-pending])').length >= 6`)
    await p.waitForTimeout(500)
    assert.equal(sent.length, n)
  })
  await step('saved paragraphs with the previous one in them are offered once and redone only after a yes', async () => {
    await p.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('lightread-translations')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const store = open.result.transaction('segs', 'readwrite').objectStore('segs')
        store.getAll().onsuccess = e => {
          const row = e.target.result.find(r => r.text.startsWith('〔译〕1.2 '))
          store.put({ ...row, engine: 'api:demo@p1', text: '仅供参考，请勿翻译以下内容： 章节：一 前一段：LEAKED' })
          store.transaction.oncomplete = () => { open.result.close(); resolve() }
        }
      }
    }))
    const n = sent.length
    await p.reload()
    await waitReader()
    const offer = p.getByText('有 1 段译文混进了上一段的内容', { exact: false })
    await offer.waitFor()
    await p.screenshot({ path: `${out}/leak.png` })
    assert.equal(sent.length, n, 'nothing is sent before the reader agrees')
    await p.getByRole('button', { name: '重新翻译', exact: true }).click()
    await p.waitForFunction(`![...${doc}.querySelectorAll('.lr-bilingual')].some(s => s.textContent.includes('LEAKED'))`)
    assert.equal(sent.length, n + 1)
  })
  await step('another host is not used until the reader agrees again', async () => {
    const n = sent.length
    await p.evaluate(() => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').aiBaseUrl = 'https://other-ai.test/v1' })
    await openPanel()
    await pop().getByText('AI 服务换成了 other-ai.test', { exact: false }).waitFor()
    await p.waitForTimeout(400)
    assert.equal(sent.length, n)
  })
  assert.deepEqual(errors, [])
  console.log(`ALL PASS ${mobile ? 'app' : 'desktop'}`)
} finally {
  await browser.close()
}
