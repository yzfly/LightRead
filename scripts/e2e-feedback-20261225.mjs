/**
 * 2026-12-25 读者反馈的浏览器端到端: 段首缩进 / 各家 AI 设置分开记 + 点睛连接测试 / 书库地址填成网页。
 *   npx vite --port 5180 --strictPort                      然后 E2E_BASE=http://localhost:5180 node scripts/e2e-feedback-20261225.mjs
 *   LIGHTREAD_UI=mobile npx vite --port 5181 --strictPort  然后 E2E_MOBILE=1 E2E_BASE=http://localhost:5181 node …
 * 网络由页面内的 fetch 替身回答, 不联网。截图在 E2E_OUT (默认 /tmp/lightread-feedback-20261225)。
 */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { strToU8, zipSync } from 'fflate'

const base = process.env.E2E_BASE || 'http://localhost:5180'
const mobile = process.env.E2E_MOBILE === '1'
const out = `${process.env.E2E_OUT || '/tmp/lightread-feedback-20261225'}/${mobile ? 'app' : 'desktop'}`
await mkdir(out, { recursive: true })

function epub() {
  const text = '这一段正文用来检查段首缩进是否只补在该补的地方。'.repeat(6)
  const body = `<h1>第一章</h1>
<p id="plain">${text}</p><p id="full">　　${text}</p><p id="own" style="text-indent: 1em">${text}</p>
<p id="two" style="text-indent: 2em">${text}</p><p id="centre" style="text-align: center">* * *</p><div class="poem"><p id="verse">床前明月光</p></div>
<ul><li><p id="item">列表里的一段</p></li></ul>${`<p>${text}</p>`.repeat(30)}`
  const files = {
    'META-INF/container.xml': '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'c.opf': `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:lightread-e2e-indent</dc:identifier><dc:title>缩进样书</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2026-12-25T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
    'nav.xhtml': '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>n</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">第一章</a></li></ol></nav></body></html>',
    'c1.xhtml': `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title><style>p { margin: 0 }</style></head><body>${body}</body></html>`,
  }
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
  }))
}

const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...(mobile ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 860 } }),
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) {
    localStorage.setItem('lightread-settings', JSON.stringify({
      version: 18, language: 'zh', ttsEngine: 'system', aiProvider: 'custom', aiBaseUrl: 'https://qa-ai.test/v1', aiModel: 'qa-model', aiApiKey: 'qa-key',
    }))
  }
  const qa = window.__qa = { bodies: [], marks: true }
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    const url = decodeURIComponent(String(input?.url ?? input))
    if (url.includes('qa-site.test')) {
      return new Response('<!DOCTYPE html><html><head><title>Checking your browser ...</title></head></html>', { status: 503, headers: { 'content-type': 'text/html' } })
    }
    if (!url.includes('qa-ai.test')) return realFetch(input, init)
    const body = JSON.parse(init.body)
    qa.bodies.push(body)
    const dianjing = (body.max_tokens ?? body.max_completion_tokens) >= 1000
    const message = { content: !dianjing ? 'OK' : qa.marks || body.thinking?.type === 'disabled' ? '[{"t":"key","s":"1.1","r":3}]' : '' }
    return Response.json({ choices: [{ message, finish_reason: message.content ? 'stop' : 'length' }] })
  }
})
const p = await ctx.newPage()
p.setDefaultTimeout(10000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const shot = name => p.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' })
const step = async (name, fn) => {
  try { await fn() } catch (e) { await shot('failed').catch(() => {}); console.log('FAILED', name, errors); throw e }
  console.log('PASS', name)
}
const indents = () => p.evaluate(() => {
  const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
  const em = id => {
    const el = doc.getElementById(id)
    const s = doc.defaultView.getComputedStyle(el)
    if (id === 'full') {
      const text = el.firstChild
      // Flush paragraphs swap the spaces one for one for zero-width characters; offsets must not move
      if (!/^[\u3000\ufeff]{2}[^\s]/.test(text.data)) throw new Error('The source spaces were removed')
      const glyph = doc.createRange()
      glyph.setStart(text, 2)
      glyph.setEnd(text, 3)
      const left = glyph.getBoundingClientRect().left - el.getClientRects()[0].left
      return Math.abs(left) < 0.15 * parseFloat(s.fontSize) ? 0 : Math.round(left / parseFloat(s.fontSize))
    }
    return Math.round(parseFloat(s.textIndent) / parseFloat(s.fontSize) * 10) / 10
  }
  return Object.fromEntries(['plain', 'full', 'own', 'two', 'centre', 'verse', 'item'].map(id => [id, em(id)]))
})
const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')))
const ready = () => p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.getElementById('plain'))
const openPanel = async () => {
  if (!mobile) return p.locator('button[title="排版设置"]').first().click()
  const { width, height } = p.viewportSize()
  const entry = p.locator('.dock button', { hasText: '排版' })
  if (!await entry.isVisible()) { await p.touchscreen.tap(width / 2, height / 2); await p.touchscreen.tap(width / 2, height / 2) }
  await entry.click()
}
const FLUSH = { plain: 0, full: 0, own: 0, two: 0, centre: 0, verse: 0, item: 0 }
const TWO = { ...FLUSH, plain: 2, full: 2, own: 1, two: 2 }

try {
  await step('First-line switch: flush by default, never double indent, persist both states', async () => {
    await p.goto(`${base}/#/library`)
    await p.setInputFiles('input[type=file][multiple]', [{ name: 'indent.epub', mimeType: 'application/epub+zip', buffer: epub() }])
    await p.locator('.book-card').first().click()
    await ready()
    assert.deepEqual(await indents(), FLUSH)
    await openPanel()
    const row = p.getByRole('switch', { name: '段首缩进两字' })
    await row.scrollIntoViewIfNeeded()
    assert.equal(await row.isChecked(), false)
    await row.check()
    await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('[data-lr-indent]'))
    assert.deepEqual(await indents(), TWO)
    await shot('indent')
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('lightread-settings')).reader?.firstLineIndent === 'two')
    await p.reload()
    await ready()
    assert.deepEqual(await indents(), TWO)
    await shot('indent-reopened')
    await openPanel()
    assert.equal(await row.isChecked(), true)
    await row.uncheck()
    await p.waitForFunction(() => !document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('[data-lr-indent]'))
    assert.deepEqual(await indents(), FLUSH)
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('lightread-settings')).reader?.firstLineIndent === 'none')
    await p.reload()
    await ready()
    assert.deepEqual(await indents(), FLUSH)
  })

  await step('Markdown 书摘在空笔记面板导入，取消不写入，再导入不重复', async () => {
    await p.reload()
    await ready()
    if (mobile) {
      await p.locator('.content').dispatchEvent('click')
      await p.locator('.dock button').filter({ hasText: '笔记' }).click()
    } else await p.locator('button[title="笔记"]').first().click()
    const choose = async () => {
      const chooser = p.waitForEvent('filechooser')
      await p.locator('.anno-import').click()
      await (await chooser).setFiles({ name: '笔记.md', mimeType: 'text/markdown',
        buffer: Buffer.from('> 床前明月光\n\n导入的想法\n\n> 这一段正文\n\n> 书中不存在') })
    }
    const stored = () => p.evaluate(async () => {
      const store = await (await import('/src/storage/index.ts')).getStorage()
      return store.listAnnotations(location.hash.split('/').at(-1).split('?')[0])
    })
    await choose()
    await p.locator('.confirm-message').filter({ hasText: '跳过 2 条' }).waitFor()
    await p.locator('.confirm-cancel').click()
    assert.equal((await stored()).length, 0)
    await choose()
    await p.locator('.confirm-accept').click()
    await p.getByText('导入的想法', { exact: true }).first().waitFor()
    const [first] = await stored()
    assert.match(first.cfi, /^epubcfi\(/)
    assert.equal(first.note, '导入的想法')
    await choose()
    await p.getByText(/没有可新增的书摘/).first().waitFor()
    assert.equal((await stored()).length, 1)
    await shot('notes-import')
  })

  await step('AI: 换到别家再换回来, 地址 / 名称 / Key 都在, 且不带给别家', async () => {
    await p.goto(`${base}/#/settings${mobile ? '?page=ai' : ''}`)
    const pick = async id => {
      await p.locator('#ai-provider').click()
      await p.locator(`.app-select-option[data-value="${id}"]`).click()
      await p.waitForFunction(id => JSON.parse(localStorage.getItem('lightread-settings')).aiProvider === id, id)
    }
    await pick('deepseek')
    assert.equal((await saved()).aiApiKey, '')
    await pick('custom')
    const s = await saved()
    assert.deepEqual([s.aiBaseUrl, s.aiModel, s.aiApiKey], ['https://qa-ai.test/v1', 'qa-model', 'qa-key'])
  })

  await step('AI 连接测试: 说清点睛能不能用, 思考用完上限时给出原因', async () => {
    const run = p.getByRole('button', { name: /测试/ }).locator('visible=true').first()
    await run.click()
    await p.getByText('点睛也可以用').waitFor()
    await shot('ai-ok')
    await p.evaluate(() => { window.__qa.marks = false })
    await run.click()
    await p.getByText(/模型达到输出上限/).waitFor()
    await shot('ai-thinking')
    assert.deepEqual((await p.evaluate(() => window.__qa.bodies.map(b => b.max_tokens ?? b.max_completion_tokens))).slice(-2), [1500, 8000])
    const toggle = p.locator('.toggle-row').filter({ hasText: '点睛和翻译时关闭深度思考' })
    await toggle.locator('input').check()
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('lightread-settings')).dianjing.disableThinking)
    await run.click()
    await p.getByText('点睛也可以用').waitFor()
    const bodies = await p.evaluate(() => window.__qa.bodies.slice(-2))
    assert.equal(bodies[0].thinking, undefined)
    assert.deepEqual(bodies[1].thinking, { type: 'disabled' })
    await p.reload()
    await toggle.locator('input:checked').waitFor({ state: 'attached' })
    await shot('ai-disable-thinking')
  })

  await step('书库地址是网页: 提示清楚, 再点一次仍可添加, 打开后可去浏览器', async () => {
    await p.goto(`${base}/#/catalogs`)
    await p.locator('.add-source-card, .add-source-btn').locator('visible=true').first().click()
    await p.locator('#src-url').fill('https://qa-site.test/')
    await p.locator('#src-name').fill('网站').catch(() => {})
    const add = p.locator('.modal, [role=dialog]').getByRole('button', { name: '添加', exact: true })
    await add.click()
    await p.locator('#src-url-error').filter({ hasText: '网页' }).waitFor()
    await shot('source-webpage')
    await p.getByRole('button', { name: '仍然添加' }).click()
    await p.locator('#src-url').waitFor({ state: 'hidden' })
    await p.getByText('qa-site.test', { exact: true }).locator('visible=true').first().click()
    await p.getByRole('button', { name: /打开网站/ }).locator('visible=true').first().waitFor()
    await p.getByText('这个地址打开的是网页').first().waitFor()
    await shot('source-opened')
  })
  await step('TXT respects the switch and upgrades keep an explicit two-character preference', async () => {
    const text = '第一章 清晨\n\n' + '河边有一棵树，树下放着一张木椅。\n\n'.repeat(30)
    await p.goto(`${base}/#/library`)
    await p.setInputFiles('input[type=file][multiple]', [{ name: 'IndentTest.txt', mimeType: 'text/plain', buffer: Buffer.from(text) }])
    await p.locator('.book-card').filter({ hasText: 'IndentTest' }).first().click()
    const expectIndent = em => p.waitForFunction(target => {
      const doc = document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc
      const first = doc?.querySelector('p')
      if (!first?.textContent.includes('河边有一棵树')) return false
      const style = doc.defaultView.getComputedStyle(first)
      return Math.abs(parseFloat(style.textIndent) / parseFloat(style.fontSize) - target) < 0.05
    }, em)
    await expectIndent(0)
    // Seed the old preferences after unload, before the new store reads them.
    await p.addInitScript(() => {
      if (window !== window.top) return
      const value = sessionStorage.getItem('legacy-indent')
      if (!value) return
      sessionStorage.removeItem('legacy-indent')
      const state = JSON.parse(localStorage.getItem('lightread-settings'))
      state.version = 20
      state.reader.firstLineIndent = value
      localStorage.setItem('lightread-settings', JSON.stringify(state))
    })
    for (const value of ['two', 'original']) {
      await p.evaluate(value => sessionStorage.setItem('legacy-indent', value), value)
      await p.reload()
      await expectIndent(value === 'two' ? 2 : 0)
      await openPanel()
      assert.equal(await p.getByRole('switch', { name: '段首缩进两字' }).isChecked(), value === 'two')
      await p.locator('.tp-close').click()
    }
  })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
