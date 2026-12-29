// E2E_BASE=http://localhost:5173 [E2E_MOBILE=1] node scripts/e2e-html-page.mjs
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const html = `<!doctype html><html lang="en" class="guide" data-edition="one">
<head><title>Page layout</title>
<style>
  .guide[data-edition="one"] .tiles { display:grid; grid-template-columns:1fr 1fr; gap:10px }
  body.study > main { display:grid; gap:16px }
  .study section { padding:12px; border:2px solid var(--edge) }
  th { background: #196957; color: white }
  section > p { margin:0; line-height:1.25; text-align:left }
  @media (max-width:600px) { .guide[data-edition="one"] .tiles { grid-template-columns:1fr } }
</style>
<style media="print">main { display:none !important }</style></head>
<body class="study" id="page" style="--edge:#156a52" onload="window.__pageRan=true">
<script>window.__pageRan=true</script>
<main>
<h1>Reading guide</h1><div class="tiles">
<section><h2>One</h2><p>First paragraph.</p><p>Second paragraph.</p></section>
<section><h2>Two</h2><p>One more paragraph.</p></section>
</div>
<svg viewBox="0 0 16 16" width="16" height="16" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="6"/></svg>
<table><tr><th>Label</th><td>Cell</td></tr></table>
${'<p>Read to the end of this document.</p>'.repeat(42)}
<h2 id="end">Last topic</h2><p>End.</p></main></body></html>`
const browser = await chromium.launch()
try {
  for (const manual of [false, true]) {
    const p = await browser.newPage({
      viewport: mobile ? { width: 360, height: 800 } : { width: 1280, height: 860 },
      isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', serviceWorkers: 'block',
    })
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    await p.addInitScript(manual => {
      if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({
        version: 21, language: 'zh', usageStats: false,
        reader: { flow: 'paginated', theme: 'light' }, layoutOverrides: { reader: { flow: manual } },
      }))
    }, manual)
    await p.goto(base + '/#/library')
    await p.setInputFiles('input[type=file][multiple]', [{ name: 'guide.html', mimeType: 'text/html', buffer: Buffer.from(html) }])
    await p.locator('.book-card').first().click()
    const ready = () => p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelector('.tiles') && !document.querySelector('.state'))
    await ready()
    const pageState = () => p.evaluate(() => {
      const v = document.querySelector('foliate-view')
      const doc = v.renderer.getContents()[0].doc
      const css = sel => doc.defaultView.getComputedStyle(doc.querySelector(sel))
      const para = css('section p + p')
      return {
        grid: css('main').display, tiles: css('.tiles').gridTemplateColumns.split(' ').length,
        edge: css('section').borderTopColor, border: css('h1').borderBottomWidth, margin: para.marginTop,
        spacing: +(parseFloat(para.lineHeight) / parseFloat(para.fontSize)).toFixed(2),
        keyword: doc.defaultView.getComputedStyle(doc.querySelector('th'), '::highlight(lr-wg-kw-w)').color,
        ink: css('th').color,
        table: doc.querySelector('td')?.textContent, svg: !!doc.querySelector('svg circle'),
        unsafe: !!(doc.defaultView.__pageRan || doc.querySelector('script,[onload]')),
        scroll: v.renderer.scrolled, saved: JSON.parse(localStorage.getItem('lightread-settings')).reader.flow,
        last: v.book.toc[0].subitems?.at(-1)?.href,
      }
    })
    const state = await pageState()
    assert.equal(state.grid, 'grid')
    assert.equal(state.edge, 'rgb(21, 106, 82)')
    assert.equal(state.spacing, 1.25)
    assert.equal(state.margin, '0px')
    assert.equal(state.border, '0px')
    assert.equal(state.table, 'Cell')
    assert.equal(state.keyword, state.ink)
    assert.ok(state.svg && !state.unsafe)
    assert.equal(state.scroll, !manual)
    assert.equal(state.saved, 'paginated')
    if (!manual) assert.equal(state.tiles, mobile ? 1 : 2)
    assert.match(state.last, /#end$/)
    await p.evaluate(href => document.querySelector('foliate-view').goTo(href), state.last)
    await p.waitForFunction(() => document.querySelector('foliate-view').lastLocation?.fraction > 0.1)
    await p.reload()
    await ready()
    assert.equal((await pageState()).grid, 'grid')
    assert.deepEqual(errors, [])
    await p.close()
    console.log('PASS HTML', mobile ? 'mobile' : 'desktop', manual ? 'manual pagination' : 'automatic layout')
  }
} finally { await browser.close() }
