// 扫描 PDF → 电子书 (网页版): 从 R2 下载真实识别包, 逐页识别、中断续转、来回切换、删除识别包。
//   E2E_BASE=http://localhost:<端口> npm run e2e:scan-ocr      (E2E_MOBILE=1 测 App 界面; SHOTS=<目录> 存截图)
//   SCAN_BATCH=1 uses a 23-page scan to check the 10 + 10 + 3 path.
//   SCAN_AHEAD=1 checks automatic continuation on the same scan.
//   SCAN_PDF=<文件> SCAN_TEXT=<书里的一段字> 换成自己的扫描书
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import * as mupdf from 'mupdf'

const base = process.env.E2E_BASE ?? 'http://localhost:4173'
const mobile = process.env.E2E_MOBILE === '1'
const follow = process.env.SCAN_AHEAD === '1'
const batches = follow || process.env.SCAN_BATCH === '1'
const pages = batches ? 23 : 4
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

function pdf(pages, draw) {
  const buffer = new mupdf.Buffer()
  const writer = new mupdf.DocumentWriter(buffer, 'pdf', '')
  for (let i = 0; i < pages; i++) {
    draw(writer.beginPage([0, 0, 595, 842]), i)
    writer.endPage()
  }
  writer.close()
  return Buffer.from(buffer.asUint8Array())
}
/** 文字页栅格化后再放进 PDF, 得到只有图片的扫描版 */
function scanned() {
  const font = new mupdf.Font('Times-Roman')
  const source = mupdf.Document.openDocument(pdf(pages, (dev, page) => {
    const text = new mupdf.Text()
    text.showString(font, [22, 0, 0, -22, 60, 90], `Chapter ${page + 1}`)
    for (let row = 0; row < 14; row++) {
      text.showString(font, [14, 0, 0, -14, 60, 140 + row * 24], `Page ${page + 1} keeps the quiet harbour in view while the lamps are lit.`)
    }
    dev.fillText(text, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, [0], 1)
  }), 'application/pdf')
  return pdf(pages, (dev, i) => {
    const pixmap = source.loadPage(i).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceGray, false)
    dev.fillImage(new mupdf.Image(pixmap), [595, 0, 0, 842, 0, 0], 1)
  })
}
const file = process.env.SCAN_PDF ? readFileSync(process.env.SCAN_PDF) : scanned()
const expected = process.env.SCAN_TEXT ?? 'quiet harbour in view'

const browser = await chromium.launch()
try {
  const context = await browser.newContext({
    viewport: mobile ? { width: 392, height: 850 } : { width: 1280, height: 860 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'zh-CN',
    colorScheme: process.env.DARK === '1' ? 'dark' : 'light',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(60000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
  const original = async () => {
    await page.waitForURL(/#\/read-paper\//)
    await page.locator('.p-holder canvas').first().waitFor()
  }
  const ebookReady = () => page.waitForFunction(() =>
    document.querySelector('foliate-view')?.renderer?.getContents?.().length && !document.querySelector('.state'), null, { timeout: 300000 })
  const openCard = async () => {
    await page.goto(`${base}/#/library`)
    await page.locator('.book-card').first().click()
  }
  const reveal = async () => {
    if (await page.locator('header.bar.top.hidden').count()) {
      if (mobile) await page.locator('.content').dispatchEvent('click')
      else await page.locator('.bar-peek.top').hover()
    }
    await page.locator('header.bar.top:not(.hidden)').waitFor()
  }

  await page.goto(`${base}/#/library`)
  await page.setInputFiles('input[type=file][multiple]', [{ name: 'scan.pdf', mimeType: 'application/pdf', buffer: file }])
  await page.locator('.book-card').first().click()
  await original()
  const entry = page.locator('.pdf-view-switch').first()
  await entry.waitFor()
  await shot('1-original')

  // 第一次: 下载识别包
  await entry.click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.locator('.btn-primary').waitFor()
  await page.waitForFunction(() => !document.querySelector('[role=dialog] .btn-primary')?.disabled)
  if (batches) {
    const choices = dialog.locator('.ocr-info button')
    assert.deepEqual(await choices.allTextContents(), ['按页数', '指定页码', '整本'])
    assert.equal(await choices.last().getAttribute('aria-pressed'), 'true')
    await choices.nth(1).click()
    await dialog.locator('.ocr-range').fill('24')
    assert.equal(await dialog.locator('.btn-primary').isDisabled(), true)
    await dialog.locator('.ocr-range').fill('1, 2-10, 7')
    assert.equal(await dialog.locator('.btn-primary').isEnabled(), true)
  }
  await shot('2-dialog')
  await dialog.locator('.btn-primary').click()
  await page.waitForTimeout(400)
  await shot('3-download')
  await page.waitForURL(/#\/read\//, { timeout: 180000 })

  // 识别中: 先看原版, 再接着转
  await page.locator('.state [role=progressbar]').waitFor()
  await page.waitForFunction(() => Number(document.querySelector('.state [role=progressbar]')?.getAttribute('aria-valuenow')) > 0, null, { timeout: 120000 })
  await shot('4-reading')
  assert.equal(await page.locator('.bar.bottom').count(), 0, '识别时收起底栏')
  await page.locator('.state button').click()
  await original()
  await page.locator('.pdf-view-switch').first().click()
  await dialog.waitFor()
  await page.waitForFunction(() => !document.querySelector('[role=dialog] .btn-primary')?.disabled)
  if (batches) await dialog.locator('.ocr-info button').first().click()
  await shot('5-resume')
  await dialog.locator('.btn-primary').click()
  await page.waitForURL(/#\/read\//)
  await ebookReady()
  await reveal()
  await shot('6-ebook')
  const text = await page.evaluate(async () => {
    const { book } = document.querySelector('foliate-view')
    const parts = []
    for (const s of book.sections) parts.push((await s.createDocument()).body.textContent)
    return parts.join('\n')
  })
  assert.ok(text.replace(/\s+/g, ' ').includes(expected), `没有认出「${expected}」: ${text.slice(0, 300)}`)

  if (batches) {
    const more = page.locator('.ocr-continue')
    assert.match(await more.innerText(), /10 \/ 23/)
    await openCard()
    await ebookReady()
    await reveal()
    assert.match(await more.innerText(), /10 \/ 23/)
    if (follow) {
      const toggle = more.getByRole('button', { name: '自动续识别' })
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
      await toggle.click()
      await page.waitForFunction(() => document.querySelector('.ocr-continue')?.textContent.includes('11 / 23'))
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
      await toggle.click()
      let loaded = 10
      while (loaded < pages) {
        await page.evaluate(() => document.querySelector('foliate-view').goToFraction(1))
        await page.waitForFunction(() => document.querySelector('foliate-view').renderer.atEnd)
        // A spread can start one or more PDF pages before the last loaded page.
        const current = await page.evaluate(() => {
          const key = Object.keys(localStorage).find(k => k.startsWith('lightread-pdf-reflow-loc:'))
          return JSON.parse(localStorage.getItem(key)).page
        })
        const end = Math.min(pages, current + 10)
        assert.ok(end > loaded && current <= loaded)
        await page.waitForFunction(n => document.querySelector('.ocr-continue')?.textContent.includes(n + ' / 23'),
          end, { timeout: 180000 })
        await page.keyboard.press('PageDown')
        await page.waitForURL(url => url.hash.includes('pdfPage=' + (loaded + 1)))
        await ebookReady()
        loaded = end
        if (loaded < pages) assert.equal(await more.locator('.auto').getAttribute('aria-pressed'), 'true')
      }
      assert.equal(await more.count(), 0)
    } else {
      await page.evaluate(() => document.querySelector('foliate-view').goToFraction(1))
      await page.waitForFunction(() => document.querySelector('foliate-view').renderer.atEnd)
      for (const [first, end] of [[11, 20], [21, 23]]) {
        await reveal()
        await more.locator('button.more').click()
        await dialog.locator('.btn-primary').waitFor()
        assert.ok((await dialog.innerText()).includes(`${first}-${end}`))
        await shot(`batch-${first}`)
        await dialog.locator('.btn-primary').click()
        await page.waitForURL(url => url.hash.includes(`ocrPages=${first}-${end}`))
        await ebookReady()
        if (end === 20) {
          assert.match(page.url(), /pdfPage=11(?:&|$)/)
          assert.match(await more.innerText(), /20 \/ 23/)
        } else assert.equal(await more.count(), 0)
      }
    }
  }

  if (process.env.SCAN_LEGACY === '1') {
    // Simulate a package created before the OCR layout fix. Switching from the original
    // offers a choice, and refreshing it once must clear the prompt.
    await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const request = indexedDB.open('lightread-derived')
        request.onsuccess = () => resolve(request.result)
      })
      await new Promise((resolve, reject) => {
        const tx = db.transaction('reflow', 'readwrite')
        const store = tx.objectStore('reflow')
        const all = store.getAll()
        all.onsuccess = () => {
          for (const row of all.result.filter(row => row.scan)) {
            delete row.pkg.scanLayout
            store.put(row)
          }
        }
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      db.close()
    })
    for (const action of ['读旧版', '重新识别']) {
      await reveal()
      await page.locator('.pdf-switch').click()
      await original()
      await entry.click()
      const button = dialog.getByRole('button', { name: action, exact: true })
      await button.waitFor()
      await page.waitForTimeout(400)
      await shot('legacy')
      await button.click()
      await page.waitForURL(/#\/read\//)
      await ebookReady()
    }
    await reveal()
    await page.locator('.pdf-switch').click()
    await original()
    await entry.click()
    await page.waitForURL(/#\/read\//)
    await ebookReady()
  }

  // 断网、删掉识别包后, 转好的书照样打开
  await page.goto(`${base}/#/settings?${mobile ? 'page' : 'section'}=data`)
  const row = page.locator('.row').filter({ hasText: 'PDF 离线识别包' })
  await row.scrollIntoViewIfNeeded()
  await shot('7-settings')
  await row.getByRole('button', { name: '删除' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '删除' }).click()
  await row.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => caches.has('lightread-ocr')), false)
  await openCard()
  await page.waitForURL(/#\/read\//)
  await ebookReady()
  await page.reload()
  await ebookReady()

  await reveal()
  await page.locator('.pdf-switch').click()
  await original()
  assert.deepEqual(errors, [])
  console.log(`PASS ${mobile ? 'App' : 'desktop'} 扫描识别: 下载 → 识别 → 中断续转 → 阅读 → 删除识别包 → 重开 → 切回原版`)
} finally {
  await browser.close()
}
