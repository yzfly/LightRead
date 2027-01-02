// Run once for each UI with E2E_BASE set to that client's Vite server.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const browser = await chromium.launch()
const p = await browser.newPage({
  viewport: mobile ? { width: 393, height: 852 } : { width: 1460, height: 900 },
  isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
p.setDefaultTimeout(12000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const card = p.locator('.book-card').filter({ hasText: '星光书架' }).first()
const info = async () => {
  if (mobile) {
    await card.locator('.meta-more').click()
    await p.getByRole('button', { name: '书籍信息' }).click()
  } else {
    await card.click({ button: 'right' })
    await card.locator('.action.info').click()
  }
  await p.locator('.text-cover').waitFor()
}
try {
  await p.goto((process.env.E2E_BASE ?? 'http://127.0.0.1:5173') + '/#/library')
  const text = '第一章 出发\n\n' + '远山在落日的余晖里逐渐隐去。\n\n'.repeat(140)
  await p.setInputFiles('input[type=file][multiple]', { name: '星光书架.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
  await info()
  const img = p.locator('.text-cover img')
  await p.waitForFunction(() => document.querySelector('.text-cover img')?.naturalWidth === 480)
  await p.setInputFiles('.text-cover input', 'public/icon-192.png')
  await p.waitForFunction(() => document.querySelector('.text-cover img')?.naturalWidth === 192)
  await p.reload()
  await info()
  await img.evaluate(el => el.decode())
  assert.equal(await img.evaluate(el => el.naturalWidth), 192)
  await p.locator('.text-cover').getByText('恢复文字封面').click()
  await img.waitFor({ state: 'detached' })
  await p.keyboard.press('Escape')
  await p.reload()
  await info()
  assert.equal(await img.count(), 0)
  await p.keyboard.press('Escape')
  console.log('PASS TXT generated, replaced, persisted, cleared')
  await card.click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  if (mobile) {
    if (!await p.locator('.dock').isVisible()) await p.mouse.dblclick(196, 355)
    await p.locator('.dock button').filter({ hasText: '排版' }).click()
  } else await p.locator('button[title="排版设置"]').first().click()
  await p.locator('.paper-width button').getByText('全宽').click()
  await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getAttribute('max-inline-size') === '8192px')
  if (mobile) await p.locator('#typo-tab-color').click()
  const hex = p.locator('.paper-color input[type=text]')
  await hex.fill('#152336')
  await hex.press('Enter')
  const applied = () => p.waitForFunction(() => {
    const doc = document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc
    return doc?.body && getComputedStyle(document.querySelector('.reader')).backgroundColor === 'rgb(21, 35, 54)'
      && doc.defaultView.getComputedStyle(doc.body).color === 'rgb(255, 255, 255)' && doc.body.textContent.includes('远山')
  })
  await applied()
  assert.equal(await p.locator('.settings-pop').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
  await p.reload()
  await applied()
  console.log('PASS full width, dark custom paper, contrast and reload')
  await p.evaluate(() => { location.hash = '/settings' })
  if (mobile) await p.getByRole('button', { name: 'PDF 与排版' }).click()
  const choice = p.locator('label').filter({ hasText: '同步阅读排版' }).locator('input').first()
  await choice.waitFor({ state: 'attached' })
  assert.equal(await choice.isChecked(), true)
  await choice.locator('xpath=../..').click()
  await p.waitForFunction(() => JSON.parse(localStorage.getItem('lightread-settings')).syncReadingLayout === false)
  await p.reload()
  await choice.waitFor({ state: 'attached' })
  assert.equal(await choice.isChecked(), false)
  assert.deepEqual(errors, [])
  console.log('PASS independent reading layout persists')
} catch (error) {
  console.error(p.url(), errors, (await p.locator('body').innerText()).slice(0, 400))
  throw error
} finally {
  await browser.close()
}
