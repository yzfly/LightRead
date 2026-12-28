// Run against the built desktop client with E2E_BASE=http://localhost:4173.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1220, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto((process.env.E2E_BASE || 'http://localhost:4173') + '/#/library')
  const titles = ['Evening walk', 'City lights']
  await page.setInputFiles('input[type=file][multiple]', titles.map(name => ({
    name: name + '.txt', mimeType: 'text/plain', buffer: Buffer.from((name + ' through the streets at dusk.\n\n').repeat(300)),
  })))
  const ready = async n => page.waitForFunction(count => {
    const views = [...document.querySelectorAll('.document-pane foliate-view')]
    return views.length === count && views.every(v => v.renderer?.getContents?.().length)
  }, n)
  for (const name of titles) {
    await page.locator('.book-card').filter({ hasText: name }).click()
    await ready(1)
    if (name === titles[0]) await page.locator('.tab-add').click()
  }
  await page.locator('.tab-compare').click()
  await ready(2)
  const panes = page.locator('.document-pane')
  const texts = await panes.evaluateAll(elements => elements.map(el =>
    el.querySelector('foliate-view').renderer.getContents()[0].doc.body.innerText))
  titles.forEach((title, i) => assert.ok(texts[i].includes(title)))
  const initialWidth = (await panes.first().boundingBox()).width
  await page.locator('.divider').press('ArrowRight')
  await page.waitForFunction(w => document.querySelector('.document-pane').clientWidth > w, initialWidth)
  await page.locator('.tab-name').first().click()
  await page.waitForFunction(() => document.querySelector('.document-pane')?.classList.contains('focused'))
  assert.equal(await page.locator('.current .tab-name').innerText(), titles[0])
  await page.setViewportSize({ width: 700, height: 800 })
  await ready(1)
  await page.setViewportSize({ width: 1220, height: 800 })
  await ready(2)
  await page.locator('.tab-compare').click()
  await ready(1)
  await page.keyboard.press('Control+Tab')
  await page.waitForFunction(title => document.querySelector('.current .tab-name')?.innerText === title, titles[1])
  await ready(1)
  await page.keyboard.press('Control+w')
  await page.waitForFunction(() => document.querySelectorAll('.reader-tab').length === 1)
  assert.equal(await page.locator('.current .tab-name').innerText(), titles[0])
  await page.locator('.tab-close').click()
  await page.locator('.book-card').first().waitFor()
  assert.equal(await page.locator('.reader-tab').count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS independent documents, resizing, focus, narrow layout, keyboard and close')
} finally {
  await browser.close()
}
