// 在隔离书库导入格式语料中的公版 CBZ，验证跨页重建、方向与当前页。
import { chromium } from 'playwright'
import { homedir } from 'node:os'
import assert from 'node:assert/strict'
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.setDefaultTimeout(10000)
  await page.goto((process.env.E2E_BASE ?? 'http://localhost:4173') + '/#/library')
  await page.setInputFiles('input[type=file][multiple]', process.env.CBZ ?? `${homedir()}/.cache/lightread-format-corpus/comic/Whats-Cookin-007-1943.cbz`)
  await page.locator('.book-card').first().click()
  await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.index >= 0)
  await page.evaluate(() => document.querySelector('foliate-view').goTo(1))
  await page.locator('button[title="排版设置"]').first().click()
  async function check(label, count, rtl) {
    await page.locator('.settings-pop').getByRole('button', { name: label, exact: true }).click()
    await page.waitForFunction(({ count, rtl }) => {
      const r = document.querySelector('foliate-view').renderer
      const docs = r.getContents()
      return r.rtl === rtl && r.index === 1 && docs.length === count && docs.every(({ doc }) => doc?.images[0]?.naturalWidth > 0)
    }, { count, rtl })
    const side = await page.evaluate(() => {
      const r = document.querySelector('foliate-view').renderer
      return r.getSpreadOf(r.book.sections[1]).side
    })
    assert.equal(side, count === 1 ? 'center' : rtl ? 'right' : 'left')
    console.log('PASS', label, count, side)
  }
  await check('单页', 1, false)
  await check('双页', 2, false)
  await check('从右至左', 2, true)
  await check('从左至右', 2, false)
  await check('单页', 1, false)
  await page.locator('.tp-close').click()
  // 整页都是图: 轻点右侧要翻页, 不能弹出插图放大窗
  await page.mouse.click(1250, 450)
  await page.waitForFunction(() => document.querySelector('foliate-view').renderer.index === 2)
  assert.equal(await page.locator('.illustration').count(), 0)
  console.log('PASS tap turns the comic page')
} finally { await browser.close() }
