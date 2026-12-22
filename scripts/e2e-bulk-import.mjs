// Playwright against either product. DAV only is intercepted.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { zipSync, strToU8 } from 'fflate'
import { readFileSync } from 'node:fs'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: mobile ? { width: 320, height: 720 } : { width: 1280, height: 860 },
  ...(mobile ? { userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/125 Mobile Safari/537.36' } : {}),
  hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', locale: 'zh-CN',
})
page.setDefaultTimeout(11000)
const errors = [], calls = []
page.on('pageerror', e => errors.push(e.message))
await page.addInitScript(() => {
  localStorage.setItem('lightread-settings', JSON.stringify({
    version: 18, language: 'zh', webdavUrl: 'https://dav.test/books',
    webdavUser: 'reader', webdavPass: 'local-mock', webdavSyncAuto: false,
  }))
})
const body = Buffer.from('第一章 山河\n\n' + '读书与人。'.repeat(180))
const prop = (path, dir = false) => '<d:response><d:href>' + path + '</d:href><d:propstat><d:prop>'
  + (dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:getcontentlength>' + body.length + '</d:getcontentlength>')
  + '</d:prop></d:propstat></d:response>'
let fail = true, incomplete = true
await page.route('https://dav.test/**', route => {
  const r = route.request(), path = decodeURIComponent(new URL(r.url()).pathname)
  calls.push([r.method(), path, !!r.headers().authorization])
  if (r.method() === 'GET' && path.endsWith('雨.txt') && incomplete) return route.fulfill({ body: 'incomplete' })
  if (r.method() === 'GET') return route.fulfill({ body, contentType: 'text/plain' })
  if (fail) return route.fulfill({ status: 401 })
  const listing = path === '/books/' ? [
    prop('/books/' + encodeURIComponent('文学') + '/', true), prop('/books/散文.txt'),
    prop('https://elsewhere.invalid/steal.txt'), prop('/other/outside.txt'), prop('/books/..%2Fsecret.txt'),
  ] : [prop('https://dav.test/books/文学/青山%20A.txt'), prop('/books/文学/雨.txt'), prop('/books/文学/图片.jpg')]
  return route.fulfill({ status: 207, contentType: 'application/xml',
    body: '<d:multistatus xmlns:d="DAV:">' + prop(path, true) + listing.join('') + '</d:multistatus>' })
})
const bulk = page.locator('.bulk')
const result = page.locator('.folder-dialog')
const open = async () => {
  await page.locator(mobile ? '.add-fab' : '.import-caret').click()
  const entry = page.locator('.import-bulk')
  await entry.waitFor()
  const layout = await entry.evaluate(button => {
    const measure = row => {
      const icon = row.querySelector('svg').getBoundingClientRect()
      const label = row.querySelector('.sheet-label') ?? row.lastChild
      const range = document.createRange()
      range.selectNodeContents(label)
      return [icon.width, icon.x, range.getBoundingClientRect().x]
    }
    return [measure(button), measure(button.previousElementSibling)]
  })
  assert.deepEqual(layout[0], layout[1], '网盘图标尺寸、图标和文字起点应与本地文件一致')
  await entry.click()
  await bulk.waitFor()
  assert.ok(await bulk.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
}
const shot = async name => {
  if (!process.env.E2E_OUT) return
  await page.locator('.toast').first().waitFor({ state: 'hidden' })
  await page.screenshot({ animations: 'disabled', path: process.env.E2E_OUT + '/' + name + '-' + (mobile ? 'phone' : 'desktop') + '.png' })
}
const count = async n => {
  await page.waitForFunction(n => document.querySelectorAll('.book-card').length === n, n)
  await page.locator('.import-bar').waitFor({ state: 'hidden' })
}
const zip = { name: '云盘书籍.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({
  '诗歌/月夜.txt': body, '诗歌/月夜.md': body, '小说/山路.txt': body,
  '杂项/封面.jpg': strToU8('cover'), '../逃逸.txt': body, '__MACOSX/垃圾.txt': body,
})) }
try {
  await page.goto(base + '/#/library')
  await open()
  await shot('bulk')
  const picker = bulk.locator('input[type=file]')
  await picker.setInputFiles({ ...zip, buffer: Buffer.from('invalid') })
  await bulk.getByRole('alert').waitFor()
  const files = [zip]
  if (process.env.PDF_FIXTURE) files.push({ name: '下载文件.bin', mimeType: 'application/octet-stream', buffer: readFileSync(process.env.PDF_FIXTURE) })
  const initial = files.length + 1
  await picker.setInputFiles([...files, { ...zip, name: 'broken.zip', buffer: Buffer.from('invalid') }])
  await result.waitFor()
  assert.match(await result.innerText(), /已跳过/)
  assert.match(await result.innerText(), new RegExp('找到 ' + initial + ' 本书'))
  await result.locator('.folder-selected summary').click()
  assert.doesNotMatch(await result.innerText(), /逃逸|垃圾/)
  if (initial === 3) assert.match(await result.innerText(), /下载文件.pdf/)
  await result.locator('.folder-confirm').click()
  await count(initial)
  await open()
  await picker.setInputFiles(zip)
  await result.waitFor()
  assert.ok(await result.locator('.folder-confirm').isDisabled())
  await result.getByText('取消', { exact: true }).click()
  await open()
  const browse = bulk.getByText('浏览 WebDAV')
  await browse.click()
  await bulk.getByRole('alert').waitFor()
  fail = false
  await browse.click()
  const literature = bulk.getByRole('button', { name: '文学' })
  await literature.waitFor()
  assert.doesNotMatch(await bulk.innerText(), /outside|steal|secret/)
  await literature.click()
  await bulk.getByText('青山 A.txt').waitFor()
  await bulk.getByText('返回').click()
  await bulk.getByRole('checkbox', { name: '文学' }).check()
  await shot('webdav')
  await page.getByText(/预览所选/).click()
  await result.waitFor()
  assert.match(await result.innerText(), /找到 2 本书/)
  assert.ok(calls.every(([m,,auth]) => m === 'PROPFIND' && auth))
  await result.getByText('取消', { exact: true }).click()
  await open()
  await browse.click()
  await bulk.getByText('全选').click()
  await page.getByText(/预览所选/).click()
  await result.locator('.folder-confirm').click()
  await count(initial + 2)
  await page.getByText('未导入 1 个文件').waitFor()
  incomplete = false
  await page.getByText('只重试失败项').click()
  await count(initial + 3)
  assert.deepEqual(calls.filter(([m]) => m === 'GET').map(c => c[1]).sort(), ['/books/文学/青山 A.txt', '/books/文学/雨.txt', '/books/文学/雨.txt', '/books/散文.txt'].sort())
  assert.ok(calls.every(([m,,auth]) => ['GET','PROPFIND'].includes(m) && auth))
  await page.reload()
  await count(initial + 3)
  await open()
  const books = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['分类/长篇' + i + '.txt', body]))
  await picker.setInputFiles({ ...zip, name: '百本.zip', buffer: Buffer.from(zipSync(books)) })
  await result.getByRole('button', { name: '添加 100 本', exact: true }).click()
  await count(initial + 103)
  assert.deepEqual(errors, [])
  console.log('PASS ZIP, duplicates, safe paths, file detection, DAV auth/retry, browse, select, cancel, recursive import and reload')
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(-460), errors, calls)
  throw e
} finally { await browser.close() }
