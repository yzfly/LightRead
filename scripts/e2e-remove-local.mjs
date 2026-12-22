// #43: run against desktop or mobile with E2E_MOBILE=1. Only the WebDAV network is stubbed.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: mobile ? { width: 320, height: 720 } : { width: 1280, height: 860 },
  hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', locale: 'zh-CN',
})
page.setDefaultTimeout(12000)
const errors = []
page.on('pageerror', e => errors.push(e.message))
const file = Buffer.from('远山\n\n' + '第一章 春天的山林。\n'.repeat(500))
const hash = createHash('sha256').update(file).digest('hex')
const second = Buffer.from('大海\n\n' + '第二章 潮汐。\n'.repeat(300))
const otherHash = createHash('sha256').update(second).digest('hex')
const calls = []
let response = 'missing'
await page.route('https://dav.test/**', route => {
  const request = route.request()
  calls.push([request.method(), new URL(request.url()).pathname])
  if (response === 'missing') return route.fulfill({ status: 404 })
  const data = request.url().endsWith(otherHash) ? second : file
  return route.fulfill({ body: response === 'damaged' ? Buffer.from('broken') : data })
})
await page.addInitScript(() => {
  localStorage.setItem('lightread-settings', JSON.stringify({
    version: 18, language: 'zh', webdavUrl: 'https://dav.test', webdavSyncFiles: true,
    webdavSyncAuto: false, webdavFileDownload: 'all',
  }))
})
const card = page.locator('.book-card').first()
const dialog = page.getByRole('dialog').filter({ has: page.locator('.confirm-accept') })
const local = dialog.getByRole('button', { name: '仅删除本地文件' })
const row = () => page.evaluate(async () => {
  const db = await new Promise(resolve => {
    const req = indexedDB.open('lightread')
    req.onsuccess = () => resolve(req.result)
  })
  const books = await new Promise(resolve => {
    const req = db.transaction('books').objectStore('books').getAll()
    req.onsuccess = () => resolve(req.result)
  })
  db.close()
  return books.map(b => ({ id: b.id, bytes: b.file?.byteLength || 0, hash: b.cloudHash || '' }))
})
const openDialog = async () => {
  await card.hover()
  await card.locator('.meta-more').click()
  await page.locator(mobile ? '.sheet-row.danger' : '.action.remove').filter({ hasText: '从藏书中删除' }).click()
  await dialog.waitFor()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
}
try {
  await page.goto(base + '/#/library')
  await page.locator('input[type=file][multiple]').setInputFiles({ name: '远山.txt', mimeType: 'text/plain', buffer: file })
  await card.waitFor()
  const initial = await row()
  assert.equal(initial[0].bytes, file.length)
  await openDialog()
  if (process.env.E2E_OUT) {
    await page.locator('.toast').first().waitFor({ state: 'hidden' })
    await page.screenshot({ animations: 'disabled', path: process.env.E2E_OUT + '/remove-' + (mobile ? 'phone' : 'desktop') + '.png' })
  }
  await dialog.locator('.confirm-cancel').click()
  assert.deepEqual(calls, [])
  for (response of ['missing', 'damaged', 'ok']) {
    await openDialog()
    await local.click()
    await dialog.waitFor({ state: 'hidden' })
    if (response !== 'ok') assert.deepEqual(await row(), initial)
  }
  const expected = [{ id: initial[0].id, bytes: 0, hash }]
  assert.deepEqual(await row(), expected)
  await page.reload()
  await card.waitFor()
  assert.deepEqual(await row(), expected)
  await openDialog()
  assert.equal(await local.count(), 0)
  await dialog.locator('.confirm-cancel').click()
  response = 'missing'
  await card.click()
  await page.locator('.book-download-retry').waitFor()
  assert.deepEqual(await row(), expected)
  response = 'ok'
  await page.locator('.book-download-retry').click()
  await page.waitForURL(/#\/read\//)
  assert.deepEqual(await row(), initial)
  assert.deepEqual(calls, Array(5).fill(['GET', '/LightRead/sync/v1/files/' + hash]))
  await page.goto(base + '/#/library')
  await openDialog()
  await dialog.locator('.confirm-accept').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await row(), [])
  await page.locator('input[type=file][multiple]').setInputFiles([
    { name: '远山.txt', mimeType: 'text/plain', buffer: file },
    { name: '大海.txt', mimeType: 'text/plain', buffer: second },
  ])
  await page.locator('.book-card').nth(1).waitFor()
  await page.getByRole('button', { name: mobile ? '选择' : '管理', exact: true }).first().click()
  await page.getByRole('button', { name: '全选', exact: true }).click()
  await page.locator(mobile ? '.phone-actionbar .danger' : '.batch-bar .btn-danger').click()
  await local.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual((await row()).map(b => b.hash).sort(), [hash, otherHash].sort())
  assert.ok((await row()).every(b => b.bytes === 0))
  assert.deepEqual(errors, [])
  console.log('PASS cancel, missing/corrupt backups, local removal, restart, retry, download, full delete and batch')
} catch (err) {
  console.error((await page.locator('body').innerText()).slice(-360), errors)
  throw err
} finally {
  await browser.close()
}
