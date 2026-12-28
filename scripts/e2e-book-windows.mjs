// Several books open at the same time. On the web each one gets a browser tab; the desktop windows are checked on real devices.
// Run against the built desktop client with E2E_BASE=http://localhost:4173.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 1220, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US' })
  context.setDefaultTimeout(15000)
  const errors = []
  context.on('weberror', e => errors.push(e.error().message))
  const library = await context.newPage()
  await library.goto((process.env.E2E_BASE || 'http://localhost:4173') + '/#/library')
  const titles = ['Evening walk', 'City lights']
  await library.setInputFiles('input[type=file][multiple]', titles.map(name => ({
    name: name + '.txt', mimeType: 'text/plain', buffer: Buffer.from((name + ' through the streets at dusk.\n\n').repeat(3000)),
  })))
  const card = name => library.locator('.book-card').filter({ hasText: name })
  const text = page => page.waitForFunction(() => {
    const doc = document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc
    return doc?.body?.innerText || false
  }).then(h => h.jsonValue())

  await card(titles[0]).click({ button: 'right' })
  const [first] = await Promise.all([context.waitForEvent('page'), card(titles[0]).locator('.open-window').click()])
  const [second] = await Promise.all([context.waitForEvent('page'), card(titles[1]).click({ modifiers: ['ControlOrMeta'] })])
  assert.ok((await text(first)).includes(titles[0]))
  assert.ok((await text(second)).includes(titles[1]))
  assert.match(library.url(), /#\/library/)
  assert.equal(await library.locator('.reader-tabs, .document-pane').count(), 0)
  console.log('PASS two books open at the same time, the library stays')

  // The first page may still be settling: repeat until the jump holds
  await first.waitForFunction(async () => {
    const view = document.querySelector('foliate-view')
    if (view.lastLocation?.fraction > 0.4) return true
    await view.goToFraction(0.5)
  }, null, { polling: 400 })
  await card(titles[0]).locator('.meta').filter({ hasText: /4\d%|5\d%/ }).waitFor()
  console.log('PASS the library shows progress made in the other window')

  const store = page => page.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.settings.reader)
  const set = (page, key, value) => page.evaluate(([k, v]) => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.settings.reader[k] = v }, [key, value])
  await Promise.all([set(first, 'fontSize', 25), set(second, 'lineHeight', 2.2)])
  for (const page of [library, first, second]) {
    for (let i = 0; i < 40; i++) {
      const r = await store(page)
      if (r.fontSize === 25 && r.lineHeight === 2.2) break
      await page.waitForTimeout(100)
      if (i === 39) assert.fail(`settings differ: ${r.fontSize} ${r.lineHeight}`)
    }
  }
  await library.waitForTimeout(1000)
  const writes = await library.evaluate(() => new Promise(resolve => {
    let n = 0
    addEventListener('storage', e => { if (e.key === 'lightread-settings') n++ })
    setTimeout(() => resolve(n), 1500)
  }))
  assert.equal(writes, 0, 'windows do not keep rewriting the settings')
  const saved = await library.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')).reader)
  assert.deepEqual([saved.fontSize, saved.lineHeight], [25, 2.2])
  console.log('PASS settings changed in two windows at once both survive')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
