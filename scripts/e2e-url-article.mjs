// E2E_BASE=http://localhost:5173 [E2E_MOBILE=1] node scripts/e2e-url-article.mjs
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: mobile ? { width: 350, height: 740 } : { width: 1280, height: 800 },
    hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', locale: 'zh-CN',
  })
  await page.addInitScript(() => {
    localStorage.setItem('lightread-settings', JSON.stringify({ version: 21, language: 'zh', usageStats: false }))
  })
  const requests = []
  await page.route('https://example.org/**', route => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    return route.fulfill({
      contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' },
      body: path === '/story'
        ? `<nav>Ignore this</nav><article><h1>Seaside walk</h1>
          <p>Follow the winding trail past the boat house.</p>
          <h2>Turn left</h2><p>Take the <em>second</em> bridge.</p>
          <img src="https://example.org/image"><iframe src="https://example.org/frame"></iframe>
          <script src="https://example.org/script"></script></article>`
        : '<title>Sign in</title><p>Please sign in to continue reading this story.</p>',
    })
  })
  await page.goto(base + '/#/library')
  await page.locator(mobile ? '.add-fab' : '.import-caret').click()
  await page.locator(mobile ? '.sheet-row' : '.import-menu button').filter({ hasText: '从链接添加' }).click()
  const input = page.locator('input[type=url]')
  await input.fill('https://example.org/signin')
  await input.press('Enter')
  await page.getByText(/未找到可公开读取的正文/).first().waitFor()
  assert.equal(await page.locator('.book-card').count(), 0)
  await input.fill('https://example.org/story')
  await page.getByRole('button', { name: '下载到藏书' }).click()
  const card = page.locator('.book-card').filter({ hasText: 'Seaside walk' })
  await card.waitFor()
  await page.reload()
  await card.click()
  await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelector('em'))
  const content = await page.evaluate(() => {
    const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
    return [doc.querySelector('h2').textContent, doc.querySelector('em').textContent,
      doc.querySelectorAll('p').length, doc.body.textContent.includes('Ignore this')]
  })
  assert.deepEqual(content, ['Turn left', 'second', 2, false])
  assert.deepEqual(requests, ['/signin', '/story'])
  console.log('PASS article import, rejection and offline reopen', mobile ? 'mobile' : 'desktop')
} finally {
  await browser.close()
}
