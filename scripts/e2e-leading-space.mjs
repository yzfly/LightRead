// Paragraphs that start with full-width spaces line up with the left edge, whatever the letter spacing and alignment.
//   E2E_BASE=http://localhost:<port> node scripts/e2e-leading-space.mjs     (E2E_MOBILE=1 for the App UI)
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright'

const mobile = !!process.env.E2E_MOBILE
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
let failed = 0
const line = '漢字：山风吹过石村，少年抬头望向远方的群山与天空，心中默默想着明天的路。'
const paragraphs = Array.from({ length: 160 }, (_, i) => `<p>　　${i % 4 ? line.repeat(5).slice(i % 33, i % 33 + 14 + i) : '咚！'}</p>`).join('')
const book = Buffer.from(zipSync({
  mimetype: strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8('<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="a.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'a.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">stone</dc:identifier><dc:title>Stone village</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'),
  'c.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body>${paragraphs}</body></html>`),
}))
await Promise.all([true, false].flatMap(justify => [0, 0.19].map(async letterSpacing => {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 393, height: 852 } : { width: 1100, height: 800 }, hasTouch: mobile, isMobile: mobile, locale: 'zh-CN', serviceWorkers: 'block' })
  const name = `justify ${justify}, letter spacing ${letterSpacing}`
  try {
    await ctx.addInitScript(r => { localStorage.setItem('lightread-language', 'zh'); if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 21, language: 'zh', reader: r })) }, { justify, letterSpacing, fontSize: 22, firstLineIndent: 'none' })
    const p = await ctx.newPage(); p.setDefaultTimeout(20000)
    await p.goto(process.env.E2E_BASE + '/#/library')
    await p.locator('input[type=file][multiple]').waitFor({ state: 'attached' })
    await p.locator('input[type=file][multiple]').setInputFiles({ name: 'stone-village.epub', mimeType: 'application/epub+zip', buffer: book })
    await p.locator('.book-card').first().click()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelectorAll('p').length > 10)
    await p.waitForTimeout(1200)
    const offsets = () => p.evaluate(() => {
      const { doc } = document.querySelector('foliate-view').renderer.getContents()[0]
      return [...doc.querySelectorAll('p')].filter(x => /^\s*[\u3000\ufeff]/.test(x.textContent)).map(x => {
        const n = doc.createTreeWalker(x, 4).nextNode(), at = n.nodeValue.search(/[^\s\u3000]/), r = doc.createRange()
        r.setStart(n, at); r.setEnd(n, at + 1)
        const first = r.getClientRects()[0], box = x.getClientRects()[0]
        return Math.round((first.left - box.left) * 10) / 10
      })
    })
    const set = (key, value, own) => p.evaluate(([k, v, own]) => { const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings'); if (own) s[k] = v; else s.setReaderPreference(k, v) }, [key, value, own])
    const texts = () => p.evaluate(() => [...document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelectorAll('p')].map(x => x.textContent))
    const check = async when => { const all = await offsets(); assert.ok(all.length > 100, `${when}: only ${all.length} paragraphs`); const worst = Math.max(...all.map(Math.abs)); assert.ok(worst <= 1.5, `${when}: worst start offset ${worst}px`) ; return worst }
    const opened = await check('on opening')
    const lengths = (await texts()).map(x => x.length)
    await set('letterSpacing', 0.1)
    await p.waitForTimeout(700)
    const spaced = await check('after changing the letter spacing')
    await set('zhConvert', 't2s', true)
    await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getContents()[0].doc.body.textContent.includes('汉字'))
    await p.waitForTimeout(400)
    await check('converted to simplified')
    await set('zhConvert', 'off', true)
    await p.waitForTimeout(600)
    await check('conversion off')
    assert.deepEqual((await texts()).map(x => x.length), lengths, 'text offsets')
    const copied = await p.evaluate(() => { const { doc } = document.querySelector('foliate-view').renderer.getContents()[0]; doc.getSelection().selectAllChildren(doc.body); const data = new DataTransfer(); doc.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true })); doc.getSelection().removeAllRanges(); return data.getData('text/plain') })
    assert.ok(copied.includes('\u3000\u3000咚！') && !copied.includes('\ufeff'), 'copied text')
    await set('firstLineIndent', 'two')
    await p.waitForTimeout(600)
    assert.ok((await texts()).every(x => x.startsWith('\u3000\u3000')), 'the spaces come back')
    console.log(`PASS ${name}: opened ${opened}px, after a spacing change ${spaced}px`)
  } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`) }
  await ctx.close()
})))
await browser.close()
process.exit(failed ? 1 : 0)
