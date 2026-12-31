// Chapter translation across chapters, with a mocked OpenAI-compatible endpoint.
//   E2E_BASE=http://localhost:<port> node scripts/e2e-chapter-translate.mjs              (desktop UI, vite dev)
//   E2E_MOBILE=1 E2E_BASE=http://localhost:<port> node scripts/e2e-chapter-translate.mjs  (LIGHTREAD_UI=mobile vite dev)
// A finished chapter does not block the next one or the whole book -> only that chapter is sent -> what is on screen comes
// first while another chapter runs -> turning pages does not cut the section into paragraphs again.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...(mobile ? { viewport: { width: 392, height: 850 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 860 } }),
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) {
    localStorage.setItem('lightread-settings', JSON.stringify({
      version: 21, language: 'zh', aiProvider: 'custom', aiBaseUrl: 'https://qa-ai.test/v1', aiModel: 'demo', aiApiKey: 'test-only',
    }))
  }
})
const sent = []
let delay = 20
await ctx.route('https://qa-ai.test/**', async route => {
  const source = /<source>\n([\s\S]*)\n<\/source>/.exec(route.request().postDataJSON().messages[1].content)[1]
  sent.push(source)
  await new Promise(r => setTimeout(r, delay))
  await route.fulfill({
    headers: { 'access-control-allow-origin': '*', 'content-type': 'text/event-stream' },
    body: `data: ${JSON.stringify({ choices: [{ delta: { content: '〔译〕' + source.toUpperCase() } }] })}\n\ndata: [DONE]\n\n`,
  }).catch(() => {})
})
const p = await ctx.newPage()
p.setDefaultTimeout(12000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const failures = []
const step = async (name, fn) => {
  try { await fn(); console.log(`PASS ${name}`) } catch (e) {
    failures.push(name)
    console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 30).join('\n     ')}`)
  }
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
const setView = name => pop().getByRole('group', { name: '翻译', exact: true }).getByRole('button', { name, exact: true }).click()
const row = name => pop().locator('.tp-portrait').filter({ hasText: name }).first()
const chapterRow = () => row('本章翻译')
const start = target => target.getByRole('button', { name: '开始', exact: true })
const confirm = () => p.getByRole('dialog').filter({ hasText: 'qa-ai.test' }).filter({ hasNot: p.locator('.tp-portrait') }).getByRole('button', { name: '开始', exact: true }).click()
const goTo = async ch => {
  await p.evaluate(async label => {
    const view = document.querySelector('foliate-view')
    const flat = items => items.flatMap(i => [i, ...flat(i.subitems ?? [])])
    await view.goTo(flat(view.book.toc).find(i => i.label.trim() === label).href)
  }, `Chapter ${ch}`)
  await p.waitForTimeout(700)
}
const of = ch => sent.filter(s => s.startsWith(`${ch}.`)).length
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await p.waitForTimeout(100) }
  assert.fail(`timed out: ${what}`)
}

const N = 30
const book = [1, 2, 3, 4, 5].map(ch => `# Chapter ${ch}\n\n${Array.from({ length: N }, (_, i) => `${ch}.${i + 1} When Elizabeth walked to Netherfield she met Mr. Darcy by the gate. It was a fine morning in chapter ${ch}.`).join('\n\n')}`).join('\n\n')

try {
  await p.goto(base + '/#/library')
  await p.setInputFiles('input[type=file][multiple]', { name: 'Chapters.md', mimeType: 'text/markdown', buffer: Buffer.from(book) })
  await p.locator('.book-card').filter({ hasText: 'Chapters' }).click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelectorAll('p').length > 5)
  await p.waitForTimeout(600)

  await step('turning pages with translation off does not cut the section into paragraphs again', async () => {
    const cuts = await p.evaluate(async () => {
      const view = document.querySelector('foliate-view')
      const { doc } = view.renderer.getContents()[0]
      const { segmentSection } = await import('/src/services/bookTranslateDom.ts')
      // The selector segmentSection starts from, so that other work on the page is not counted
      const own = doc.body.querySelectorAll
      let tags
      doc.body.querySelectorAll = function (q) { tags ??= q; return own.call(this, q) }
      segmentSection(doc, 0)
      let n = 0
      doc.body.querySelectorAll = function (q) { if (q === tags) n++; return own.call(this, q) }
      for (let i = 0; i < 4; i++) { await view.next(); await new Promise(r => setTimeout(r, 150)) }
      delete doc.body.querySelectorAll
      return n
    })
    assert.equal(cuts, 0)
  })

  await goTo(1)
  await openPanel()
  await setView('双语对照')
  await pop().getByRole('button', { name: '用 AI 服务', exact: true }).click()
  await p.getByRole('dialog').filter({ hasText: 'qa-ai.test' }).filter({ hasNot: p.locator('.tp-portrait') }).getByRole('button', { name: '同意', exact: true }).click()
  await openPanel()
  await setView('关')

  await step('one chapter: only that chapter is sent, and it is reported as a chapter', async () => {
    await openPanel()
    await start(chapterRow()).click()
    await confirm()
    await until(() => of(1) >= N, 'chapter 1 translated')
    await openPanel()
    await until(async () => /已译完/.test(await chapterRow().innerText()), 'chapter 1 reported done')
    assert.doesNotMatch(await chapterRow().innerText(), /整本/)
    assert.equal(of(3) + of(4) + of(5), 0)
  })
  await step('the next chapter can be translated after the first is done', async () => {
    await goTo(3)
    await openPanel()
    assert.ok(await start(chapterRow()).isEnabled(), 'Start is disabled in the next chapter')
    assert.ok(await start(row('整本翻译')).isEnabled(), 'the whole book cannot be started either')
    await start(chapterRow()).click()
    await confirm()
    await until(() => of(3) >= N, 'chapter 3 translated')
    assert.equal(of(4) + of(5), 0)
  })
  await step('the page on screen comes first while another chapter is still being translated', async () => {
    delay = 900
    await goTo(4)
    await openPanel()
    await start(chapterRow()).click({ timeout: 3000 })
    await confirm()
    await until(() => of(4) >= 2, 'chapter 4 started')
    await openPanel()
    await setView('双语对照')
    await p.waitForTimeout(600) // the saved translations are being inserted
    await goTo(5)
    assert.ok(of(4) < N - 4, 'chapter 4 finished too early for this check')
    await until(() => of(5) >= 4, 'chapter 5 on screen is translated').catch(async e => {
      if (process.env.E2E_OUT) await p.screenshot({ path: `${process.env.E2E_OUT}/failed.png` })
      const shown = await p.evaluate(() => { const r = document.querySelector('foliate-view').renderer; return r.getContents().map(c => [c.index, c.doc.body.textContent.trim().slice(0, 40), c.doc.querySelectorAll('.lr-bilingual').length]).concat([[r.start, r.end, r.viewSize]]) })
      throw new Error(`${e.message}; sent ${[1, 2, 3, 4, 5].map(of)}; showing ${JSON.stringify(shown)}; panel: ${await pop().innerText().catch(() => 'closed')}`)
    })
    assert.ok(of(4) < N, 'chapter 4 had to finish first')
  })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
if (failures.length) { console.log(`${failures.length} FAILED ${mobile ? 'app' : 'desktop'}`); process.exit(1) }
console.log(`ALL PASS ${mobile ? 'app' : 'desktop'}`)
