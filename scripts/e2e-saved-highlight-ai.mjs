// Issue #42. Run against Vite dev, E2E_MOBILE=1 for LIGHTREAD_UI=mobile.
// Optional PDF_FIXTURE points to the corpus Attention-Is-All-You-Need.pdf.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: mobile ? { width: 320, height: 728 } : { width: 1280, height: 800 },
  hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', locale: 'zh-CN',
})
page.setDefaultTimeout(15000)
const calls = []
await page.route('**/chat/completions', route => {
  calls.push(route.request().postDataJSON())
  return route.fulfill({ json: { choices: [{ message: { content: '测试解读成功' } }] } })
})
await page.addInitScript(() => {
  localStorage.setItem('lightread-settings', JSON.stringify({
    version: 18, language: 'zh', aiInitialPrompt: 'LR_QA_INITIAL', aiExplainPrompt: '查看原文 {text}',
    aiProvider: 'custom', aiModel: 'mock-model', aiBaseUrl: 'https://qa-ai.test/v1', pdfReflowDefault: 'original',
  }))
})

const ready = () => page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelector('p'))
const readNotes = () => page.evaluate(async () => {
  const storage = await (await import('/src/storage/index.ts')).getStorage()
  return storage.listAnnotations(location.hash.split('/').at(-1).split('?')[0])
})
try {
  await page.goto(base + '/#/library')
  await page.locator('input[type=file][multiple]').setInputFiles({
    name: '测试划线.txt', mimeType: 'text/plain',
    buffer: Buffer.from(Array.from({ length: 30 }, (_, i) => `第${i + 1}段正文，保存划线后可以回来看。`).join('\n')),
  })
  await page.locator('.book-card').first().click()
  await ready()
  const toolbar = page.locator('.highlight-bar')
  const savedMenu = mobile ? toolbar : page.locator('.annotation-pop')
  for (const [i, style] of ['色块', '下划线', '波浪线'].entries()) {
    await page.evaluate(i => {
      const { doc } = document.querySelector('foliate-view').renderer.getContents()[0]
      const p = [...doc.querySelectorAll('p')].filter(el => el.textContent.includes('保存划线'))[i]
      const range = doc.createRange()
      range.selectNodeContents(p)
      const sel = doc.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }, i)
    await toolbar.getByRole('button', { name: style, exact: true }).click()
    await toolbar.locator('.hl-color').first().click()
    await toolbar.waitFor({ state: 'hidden' })
    const target = (await readNotes()).sort((a, b) => b.createdAt - a.createdAt)[0]
    assert.match(target.text, /保存划线/)
    await page.evaluate(async ({ id, text }) => {
      const storage = await (await import('/src/storage/index.ts')).getStorage()
      await storage.updateAnnotation(id, { text, note: '书摘旁的私密笔记' })
    }, { id: target.id, text: i === 2 ? target.text.repeat(120) : target.text })
    await page.reload()
    await ready()
    const before = await readNotes()
    // Foliate reports the clicked annotation by CFI. No new text selection is made.
    await page.evaluate(cfi => {
      const view = document.querySelector('foliate-view')
      view.dispatchEvent(new CustomEvent('show-annotation', { detail: { value: cfi, index: 0 } }))
    }, target.cfi)
    await savedMenu.waitFor()
    const explain = savedMenu.getByRole('button', { name: 'AI 解读', exact: true })
    assert.equal(await explain.count(), 1, style + '缺少 AI 解读')
    if (!i && process.env.E2E_OUT) {
      await page.screenshot({ animations: 'disabled', path: process.env.E2E_OUT + '/highlight-' + (mobile ? 'phone' : 'desktop') + '.png' })
    }
    assert.equal(calls.length, i)
    const box = await explain.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width)
    if (!mobile) {
      const draft = savedMenu.locator('.note-input')
      await draft.fill('尚未保存的笔记')
      assert.ok(await explain.isDisabled())
      await draft.fill('书摘旁的私密笔记')
    }
    await explain.click()
    await page.getByText('测试解读成功', { exact: true }).last().waitFor()
    assert.equal(calls.length, i + 1)
    const savedText = before.find(a => a.id === target.id).text
    assert.equal(calls.at(-1).messages.at(-1).content, '查看原文 ' + savedText.slice(0, 1500))
    assert.match(calls.at(-1).messages[0].content, /LR_QA_INITIAL$/)
    assert.match(await page.locator(mobile ? '.aichat-user .aichat-bubble' : '.ai-msg.user .ai-bubble').last().innerText(), /^查看原文/)
    assert.ok(!JSON.stringify(calls).includes('私密笔记'))
    assert.deepEqual(await readNotes(), before)
    console.log('PASS', mobile ? 'mobile' : 'desktop', style)
    await page.reload()
    await ready()
  }
  if (process.env.PDF_FIXTURE) {
    for (const paper of [false, true]) {
      await page.goto(base + (paper ? '/#/papers' : '/#/library'))
      await page.locator('input[type=file][multiple]').setInputFiles(process.env.PDF_FIXTURE)
      const row = page.locator(mobile && paper ? '.paper-row' : '.book-card').filter({ hasText: /Attention/i }).first()
      await row.waitFor()
      await page.evaluate(async paper => {
        const storage = await (await import('/src/storage/index.ts')).getStorage()
        const b = (await storage.listBooks()).find(b => b.format === 'pdf' && (b.kind === 'paper') === paper)
        await storage.addAnnotation({
          bookId: b.id, kind: 'highlight', color: 'yellow', text: 'Attention Is All You Need',
          note: 'PDF 笔记', cfi: 'p:1:[[154,280,140,20]]', createdAt: Date.now(),
        })
      }, paper)
      await row.click()
      const highlight = page.locator('.p-hl-rect').first()
      await highlight.waitFor()
      await highlight.scrollIntoViewIfNeeded()
      const rect = await highlight.boundingBox()
      const n = calls.length
      await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
      const menu = page.locator('.anno-pop')
      const ask = menu.getByRole('button', { name: paper ? '翻译' : 'AI 解读', exact: true })
      await ask.waitFor()
      assert.equal(calls.length, n)
      assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      await menu.locator('.note-input').fill('未保存')
      assert.ok(await ask.isDisabled())
      await menu.locator('.note-input').fill('PDF 笔记')
      await ask.click()
      await page.locator('.sel-tr-out', { hasText: '测试解读成功' }).waitFor()
      assert.equal(calls.length, n + 1)
      assert.equal(calls.at(-1).messages.at(-1).content, (paper ? '' : '查看原文 ') + 'Attention Is All You Need')
      assert.equal(calls.at(-1).messages[0].content.includes('LR_QA_INITIAL'), !paper)
      assert.ok(!JSON.stringify(calls).includes('PDF 笔记'))
      console.log('PASS', mobile ? 'mobile' : 'desktop', paper ? 'PDF paper' : 'PDF book')
    }
  }
} finally {
  await browser.close()
}
