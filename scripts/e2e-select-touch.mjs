// Selecting text by touch in the paginated App reader (feedback 5f5f49f6: the page jumps while highlighting).
//   LIGHTREAD_UI=mobile npx vite --port 5181 --strictPort   then   E2E_BASE=http://localhost:5181 node scripts/e2e-select-touch.mjs
// Android ends the touch of a long press with pointercancel, never pointerup. The selection handles send no
// pointer events at all, so nothing may turn the page after that; a mouse drag past the page still does.
// Nor may the browser's own scrolling to the caret leave the view between two pages.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.E2E_BASE || 'http://localhost:5181'
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 361, height: 786 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: 'zh-CN', serviceWorkers: 'block' })
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 21, language: 'zh', reader: { flow: 'paginated' } }))
})
const p = await ctx.newPage()
p.setDefaultTimeout(15000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
try {
  await p.goto(base + '/#/library')
  const text = Array.from({ length: 60 }, (_, i) => `第${i + 1}段：山光悦鸟性，潭影空人心。这一句从页面底部一直写到下一页，用来检查划线时页面会不会自己跳走。`.repeat(2)).join('\n\n')
  await p.setInputFiles('input[type=file][multiple]', { name: '划线验收.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章 划线\n\n' + text) })
  await p.locator('.book-card').filter({ hasText: '划线验收' }).click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  await p.evaluate(() => {
    const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
    s.setReaderPreference('flow', 'paginated')
  })
  await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getAttribute('flow') === 'paginated')
  await p.waitForTimeout(800)
  await p.evaluate(async () => { await document.querySelector('foliate-view').renderer.next() })
  await p.waitForTimeout(600)
  console.log('flow', await p.evaluate(() => { const r = document.querySelector('foliate-view').renderer; return `${r.getAttribute('flow')} page ${r.page}/${r.pages}` }))

  /** Press, end the press with `end`, then extend the selection over the end of the page like a handle does */
  const select = (end, pointerType) => p.evaluate(async ([end, pointerType]) => {
    const r = document.querySelector('foliate-view').renderer
    const { doc } = r.getContents()[0]
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    const fire = type => doc.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, isPrimary: true }))
    const visible = document.querySelector('foliate-view').lastLocation.range
    const pages = [r.page]
    fire('pointerdown')
    if (end) fire(end)
    const range = doc.createRange()
    const next = [...doc.querySelectorAll('p')].find(el => visible.comparePoint(el, 0) > 0)
    range.setStart(visible.startContainer, visible.startOffset)
    range.setEnd(next.firstChild, 4)
    const sel = doc.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    for (let i = 5; i < 9; i++) {
      await wait(900)
      pages.push(r.page)
      sel.extend(next.firstChild, i)
    }
    await wait(900)
    pages.push(r.page)
    if (!end) fire('pointerup')
    sel.removeAllRanges()
    return pages
  }, [end, pointerType])

  const touch = await select('pointercancel', 'touch')
  console.log('pages, long press then handles:', touch.join(' '))
  const mouse = await select(null, 'mouse')
  console.log('pages, mouse held past the page:', mouse.join(' '))
  assert.equal(new Set(touch).size, 1, 'the page stays while the handles move')
  assert.ok(mouse.at(-1) > mouse[0], 'a held mouse still turns the page')

  // What Chromium does while a handle is dragged to the end of a line: it scrolls the pager to the caret.
  // Seen on Android 12: page 2 ended up between pages 1 and 2.
  const reveal = await p.evaluate(async () => {
    const r = document.querySelector('foliate-view').renderer
    const { doc } = r.getContents()[0]
    const start = r.start
    const visible = document.querySelector('foliate-view').lastLocation.range
    const range = doc.createRange()
    range.setStart(visible.startContainer, visible.startOffset)
    range.setEnd(visible.startContainer, Math.min(visible.startOffset + 5, visible.startContainer.length))
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.querySelector('p').scrollIntoView()
    const moved = r.start !== start
    await new Promise(resolve => setTimeout(resolve, 300))
    const after = r.start
    await r.next()
    await new Promise(resolve => setTimeout(resolve, 400))
    return { start, moved, after, next: r.start, size: r.size }
  })
  console.log('browser scrolls to the caret:', JSON.stringify(reveal))
  assert.ok(reveal.moved, 'the browser did scroll')
  assert.equal(reveal.after, reveal.start, 'the page is put back')
  assert.equal(reveal.next, reveal.start + reveal.size, 'turning the page still works with text selected')
  assert.deepEqual(errors, [])
  console.log('PASS')
} finally {
  await browser.close()
}
