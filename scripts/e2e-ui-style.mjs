#!/usr/bin/env node
/**
 * Interface style (docs/design/ink.md): an existing reader stays in Classic, picks Ink by hand, keeps it over a restart
 * and gets Classic back unchanged.
 *   E2E_BASE=http://localhost:5173 node scripts/e2e-ui-style.mjs                 # desktop and web
 *   E2E_MOBILE=1 E2E_BASE=http://localhost:5173 node scripts/e2e-ui-style.mjs    # App (LIGHTREAD_UI=mobile dev server)
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.E2E_BASE || 'http://localhost:5173'
const mobile = process.env.E2E_MOBILE === '1'
const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME || undefined })
try {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }, hasTouch: mobile, locale: 'zh-CN', colorScheme: 'light', serviceWorkers: 'block' })
  // Settings as an earlier version saved them, without an interface style
  await ctx.addInitScript(() => {
    if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 20, language: 'zh', appearance: 'light', usageStats: false, dailyGoalMinutes: 45 }))
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const look = () => page.evaluate(() => {
    const css = getComputedStyle(document.documentElement)
    return { ui: document.documentElement.dataset.ui ?? 'classic', brand: css.getPropertyValue('--brand').trim(), bar: document.querySelector('meta[name="theme-color"]').content }
  })
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')))
  const open = async () => {
    await page.goto(`${base}/#/settings`)
    await page.reload()
    await page.getByText('界面风格').first().waitFor()
  }
  const pick = async name => {
    if (mobile) {
      await page.locator('.pl-row').filter({ hasText: '界面风格' }).click()
      await page.getByRole('radio', { name, exact: true }).click()
    } else await page.getByRole('group', { name: '界面风格' }).getByRole('button', { name, exact: true }).click()
    await page.waitForTimeout(400)
  }
  await open()
  const before = await look()
  assert.equal(before.ui, 'classic', 'an existing reader stays in Classic')
  assert.equal(before.brand, '#0066cf')

  await pick('墨')
  const ink = await look()
  assert.deepEqual(ink, { ui: 'ink', brand: '#111113', bar: '#0a0a0b' })
  await page.waitForTimeout(600)
  assert.equal((await saved()).uiStyle, 'ink')
  await open()
  assert.deepEqual(await look(), ink, 'Ink is kept over a restart')

  await pick('经典')
  assert.deepEqual({ ...(await look()), bar: '' }, { ...before, bar: '' }, 'Classic comes back')
  assert.notEqual((await look()).bar, '#0a0a0b')
  await page.waitForTimeout(600)
  const after = await saved()
  assert.equal(after.uiStyle, 'classic')
  assert.equal(after.dailyGoalMinutes, 45, 'other settings are untouched')
  await open()
  assert.equal((await look()).ui, 'classic')
  assert.deepEqual(errors, [])
  console.log(`ui style e2e (${mobile ? 'app' : 'desktop'}): ok`)
} finally { await browser.close() }
