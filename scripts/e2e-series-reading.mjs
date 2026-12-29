// Run against a built desktop or mobile frontend using E2E_BASE and E2E_MOBILE=1.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'

const mobile = !!process.env.E2E_MOBILE
const base = process.env.E2E_BASE || 'http://127.0.0.1:4173'
const browser = process.env.E2E_CDP ? await chromium.connectOverCDP(process.env.E2E_CDP) : await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 820 }, hasTouch: mobile, serviceWorkers: 'block' })
page.setDefaultTimeout(process.env.E2E_CDP ? 45000 : 9000)
const errors = []
page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
const png = readFileSync(new URL('../public/icon-192.png', import.meta.url))
const file = (name, mimeType, buffer) => ({ name, mimeType, buffer })
const body = Array.from({ length: 340 }, (_,i) => `<p id="p${i}">第${i}段。山水之间，文字如流水。${'远山渐渐沉入暮色，一叶扁舟横过江面。'.repeat(6)}</p>`).join('')
const chapter = text => strToU8(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>江南</title></head><body>${text}</body></html>`)
const epub = zipSync({
  mimetype: strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">river</dc:identifier><dc:title>江南游记</dc:title><dc:language>zh</dc:language></metadata>
    <manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="img" href="img.png" media-type="image/png"/></manifest>
    <spine><itemref idref="a"/><itemref idref="b"/></spine></package>`),
  'a.xhtml': chapter(`<a class="duokan-footnote" href="b.xhtml#n1">①</a><img src="img.png" width="80" alt="插画"/>${body}`),
  'b.xhtml': chapter('<aside epub:type="footnote" id="n1">脚注正文在另一章</aside>'),
})
const wait = ms => page.waitForTimeout(ms)
const click = sel => page.locator(sel).first().click()
const doc = fn => page.evaluate(fn)
const tab = async name => {
  const button = page.getByRole('tab', { name, exact: true })
  if (await button.count()) await button.click()
}
async function settings() {
  await page.evaluate(() => document.querySelector('.bar-peek.top')?.dispatchEvent(new MouseEvent('mouseenter')))
  const toolbar = page.getByTitle('排版设置', { exact: true })
  if (await toolbar.isVisible()) await toolbar.click()
  else await page.locator('.dock button', { hasText: '排版' }).click()
  await page.locator('.book-layout').waitFor()
}
async function open() {
  await page.locator('.book-card', { hasText: '江南游记' }).click()
  await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelector('#p0'))
  await page.locator('.nav.next').waitFor({state:'attached'})
  await wait(400)
}
async function swipe(follow) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: x ? [{ x, y: 360, id: 1 }] : [],
  })
  const position = () => doc(() => document.querySelector('foliate-view').renderer.containerPosition)
  const start = await position()
  await touch('touchStart', 320)
  for (let x = 300; x >= 80; x -= 20) await touch('touchMove', x)
  const beforeLift = await position()
  if (process.env.E2E_OUT && follow) await page.screenshot({path:process.env.E2E_OUT + '-swipe.png'})
  await touch('touchEnd')
  await wait(600)
  assert.equal(beforeLift > start, follow)
  assert.ok(await position() > start)
  await cdp.detach()
}

async function resize() {
  await doc(async () => {
    const v = document.querySelector('foliate-view')
    await v.goTo('a.xhtml#p170')
    const r = v.renderer
    const render = r.render.bind(r)
    window.reflows = 0
    r.render = (...args) => { window.reflows++; return render(...args) }
  })
  await wait(400)
  // Animate the actual reading viewport in the browser so CDP latency cannot throttle the drag.
  await doc(async () => {
    const el = document.querySelector('.content')
    window.reflows = 0
    for (let i = 1; i <= 28; i++) {
      el.style.width = (1280 - i * 12) + 'px'
      await new Promise(requestAnimationFrame)
    }
  })
  await wait(480)
  const result = await doc(() => {
    const v = document.querySelector('foliate-view')
    const range = v.lastLocation.range
    return { reflows: window.reflows, atAnchor: range.intersectsNode(range.startContainer.ownerDocument.getElementById('p170')) }
  })
  console.log('28-frame resize', result)
  assert.ok(result.reflows > 0 && result.reflows <= 3)
  assert.ok(result.atAnchor)
  await page.setViewportSize({width:1024,height:760})
  await doc(() => { document.querySelector('.content').style.width = '' })
  await wait(500)
  assert.ok(await doc(() => {
    const r = document.querySelector('foliate-view').lastLocation.range
    return r.intersectsNode(r.startContainer.ownerDocument.getElementById('p170'))
  }))
}
try {
  await page.goto(base + '/#/library')
  await page.locator('input[type=file][multiple]').setInputFiles([
    file('江南游记.epub','application/epub+zip', Buffer.from(epub)),
    file('北方游记.txt','text/plain',Buffer.from('第一章 北方\n'+'远处是山。'.repeat(500))),
  ])
  await page.locator('.book-card', {hasText:'北方游记'}).waitFor()
  if (process.env.E2E_RESIZE_ONLY) {
    await open()
    await resize()
    assert.deepEqual(errors, [])
  } else {
    await click('.new-series')
    await page.locator('.organize input').first().fill('山河游记')
    for (const title of ['北方游记','江南游记']) await page.locator('.candidates button',{hasText:title}).click()
    const firstVolume = async () => (await page.locator('.organize li').first().innerText()).includes('江南游记')
    const grip = await page.locator('.organize .grip').last().boundingBox()
    const top = await page.locator('.organize li').first().boundingBox()
    await page.mouse.move(grip.x + 10, grip.y + 20)
    await page.mouse.down()
    await page.mouse.move(grip.x + 10, top.y + 6, { steps: 8 })
    await page.waitForFunction(() => document.querySelector('.organize li').innerText.includes('江南游记'))
    await page.mouse.up()
    assert.ok(await firstVolume(), 'dragged volume stays first')
    await page.locator('.organize li').last().getByLabel('上移').click()
    assert.ok(!await firstVolume())
    await page.locator('.organize li').last().getByLabel('上移').click()
    await click('.app-modal-footer .btn-primary')
    await page.locator('.folder[aria-pressed=true]').waitFor()
    await page.reload()
    await click('.folder')
    await page.locator('.folder[aria-pressed=true]').waitFor()
    assert.match(await page.locator('.book-card').first().innerText(), /江南游记/)
    assert.equal(await page.locator('.book-card').count(), 2)
    assert.deepEqual(await page.locator('.book-card .series-number').allTextContents(), ['1.', '2.'])
    await page.locator('input.search').fill('北方')
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 1)
    assert.equal(await page.locator('.book-card .series-number').innerText(), '2.')
    await page.locator('input.search').fill('')
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 2)
    if (process.env.E2E_OUT) await page.screenshot({path:process.env.E2E_OUT+'-shelf.png'})
    console.log('PASS create, reorder and reopen series')
    await click('.edit-series')
    await page.locator('.tones').getByLabel('豆沙', { exact: true }).click()
    await click('.app-modal-footer .btn-primary')
    await page.locator('.current[data-series-tone=rose]').waitFor()
    await page.reload()
    await page.locator('.folder[data-series-tone=rose]').first().click()
    await page.locator('.read-next', { hasText: '第 1 册' }).click()
    await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelector('#p0'))
    await page.goto(base + '/#/library')
    await page.locator('.folder').first().waitFor()
    if (!await page.locator('.folder[aria-pressed=true]').count()) await click('.folder')
    await page.locator('.read-next', { hasText: '第 1 册' }).waitFor()
    console.log('PASS keep the chosen colour and open the next volume from the shelf')
    // 2.23 及以前合集记在设置里: 还原成那时的数据, 载入后应移进书单记录
    await page.evaluate(async () => {
      const db = await new Promise((done, fail) => {
        const req = indexedDB.open('lightread')
        req.onsuccess = () => done(req.result)
        req.onerror = () => fail(req.error)
      })
      const store = db.transaction('booklists', 'readwrite').objectStore('booklists')
      const [list] = await new Promise(done => { const req = store.getAll(); req.onsuccess = () => done(req.result) })
      delete list.series
      await new Promise(done => { store.put(list).onsuccess = done })
      db.close()
      const saved = JSON.parse(localStorage.getItem('lightread-settings'))
      localStorage.setItem('lightread-settings', JSON.stringify({ ...saved, seriesIds: [list.id], seriesTones: { [list.id]: 'rose' } }))
      // 离开页面时应用会把内存里的设置写回去, 别让它盖掉这份旧数据
      Storage.prototype.setItem = () => {}
    })
    await page.reload()
    await page.locator('.folder[data-series-tone=rose]').first().waitFor()
    await page.waitForFunction(() => !('seriesIds' in JSON.parse(localStorage.getItem('lightread-settings'))))
    await page.reload()
    await page.locator('.folder[data-series-tone=rose]').first().click()
    console.log('PASS move series saved by 2.23 from settings into the booklist')
    await click('.edit-series')
    await page.locator('.organize input').first().fill('游记选集')
    await page.locator('.organize li').last().getByLabel('移出合集').click()
    await click('.app-modal-footer .btn-primary')
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 1)
    await page.reload()
    await page.locator('.folder', { hasText: '游记选集' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 1)
    assert.match(await page.locator('.book-card').first().innerText(), /江南游记/)
    await click('.delete-series')
    assert.match(await page.locator('.confirm-message').innerText(), /游记选集/)
    await click('.confirm-cancel')
    assert.equal(await page.locator('.folder[aria-pressed=true]').count(), 1)
    await click('.delete-series')
    await click('.confirm-accept')
    await page.locator('.folder').waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 2)
    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 2)
    assert.equal(await page.locator('.folder, .edit-series, .delete-series').count(), 0)
    console.log('PASS rename series, remove a volume, cancel and confirm deletion, retain books after reload')
    await click('.new-series')
    await page.locator('.organize input').first().fill('空合集')
    await click('.app-modal-footer .btn-primary')
    await click('.edit-series')
    await click('.detach')
    // App: 普通书单的「设为合集」在标题行「⋯」菜单里
    if (mobile) await page.getByRole('button', { name: '书单操作', exact: true }).click()
    await page.locator('.edit-series', { hasText: '设为合集' }).waitFor()
    assert.equal(await page.locator('.delete-series').count(), 0)
    await click('.edit-series')
    await click('.app-modal-footer .btn-primary')
    await click('.delete-series')
    await click('.confirm-accept')
    await page.locator('.folder').waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelectorAll('.book-card').length === 2)
    console.log('PASS empty series, detach to regular list, convert back and delete')
    await page.getByRole('button', { name: mobile ? '选择' : '管理', exact: true }).first().click()
    await page.getByRole('button', { name: '全选', exact: true }).click()
    await click(mobile ? '.phone-actionbar button:first-child' : '.batch-bar button:has-text("加入书单或合集")')
    await click('.new-series-selection')
    assert.equal(await page.locator('.organize li').count(), 2)
    await page.locator('.organize input').first().fill('游记全集')
    await click('.sort-titles')
    await page.locator('.organize li').last().getByLabel('移出合集').click()
    await click('.restore')
    assert.equal(await page.locator('.organize li').count(), 2)
    if (process.env.E2E_OUT) await page.screenshot({ path:process.env.E2E_OUT+'-edit.png' })
    await click('.app-modal-footer .btn-primary')
    await page.locator('.folder[aria-pressed=true]').waitFor()
    await click('.current .back')
    await click('.new-series')
    await page.locator('.organize input').first().fill(' 游记全集 ')
    assert.equal(await page.locator('.app-modal-footer .btn-primary').isDisabled(), true)
    await page.locator('.organize input').first().fill('我的合集')
    await click('.app-modal-footer .btn-primary')
    await page.locator('.booklist-empty .btn-primary').click()
    await click('.candidates button')
    await click('.app-modal-close')
    await click('.confirm-cancel')
    assert.equal(await page.locator('.organize li').count(), 1)
    await click('.app-modal-close')
    await click('.confirm-accept')
    await page.locator('.organize').waitFor({ state: 'detached' })
    await click('.manage-series')
    await page.locator('.directory input').fill('北方游记')
    assert.equal(await page.locator('.entry').count(), 1)
    await page.locator('.entry').getByRole('button', { name: '编辑 游记全集' }).click()
    await page.locator('.organize input').first().fill('游记全编')
    await click('.app-modal-footer .btn-primary')
    await page.locator('.folder[aria-pressed=true]', { hasText: '游记全编' }).waitFor()
    await click('.manage-series')
    await page.locator('.directory input').waitFor()
    if (process.env.E2E_OUT) await page.screenshot({ path:process.env.E2E_OUT+'-manage.png' })
    await page.locator('.entry').getByRole('button', {name:'删除 我的合集'}).click()
    await click('.confirm-accept')
    await page.locator('.entry', {hasText:'我的合集'}).waitFor({state:'detached'})
    await click('.app-modal-close')
    assert.match(await page.locator('.folder[aria-pressed=true]').innerText(), /游记全编/)
    await click('.current .delete-series')
    await click('.confirm-accept')
    await page.locator('.folder').waitFor({state:'detached'})
    console.log('PASS bulk create, restore, duplicate, empty state, discard guard, search and manage another series')
    await open()
    await doc(() => document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('a').click())
    await page.locator('.app-modal .note', {hasText:'脚注正文在另一章'}).waitFor()
    const placement = await doc(() => {
      const link = document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('a')
      const rect = link.getBoundingClientRect()
      const frame = link.ownerDocument.defaultView.frameElement.getBoundingClientRect()
      const panel = document.querySelector('.app-modal').getBoundingClientRect()
      const mask = getComputedStyle(document.querySelector('.app-modal-mask'))
      return {
        backdrop: mask.backdropFilter,
        gap: panel.top - (rect.bottom + frame.top),
        onScreen: panel.left >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight,
      }
    })
    assert.equal(placement.backdrop, 'none')
    assert.ok(placement.gap > 0 && placement.gap < 20 && placement.onScreen, JSON.stringify(placement))
    if (mobile) {
      // Touch near the left edge can be retargeted to the header on Android.
      const panel = await page.locator('.app-modal').boundingBox()
      await page.touchscreen.tap(panel.x - 7, panel.y + 18)
      await page.locator('.app-modal').waitFor({ state: 'hidden' })
    } else await click('.app-modal-close')
    await doc(() => document.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('img').click())
    await click('.zoom button:last-child')
    assert.match(await page.locator('.zoom').innerText(), /150%/)
    await click('.app-modal-close')
    console.log('PASS cross-section Duokan note and image zoom')
    await settings()
    await click('.book-layout button')
    await tab('文字')
    await click('.extras summary')
    await page.locator('.extras textarea').fill('p { color: rgb(33, 55, 88) !important }')
    await page.locator('.extras').getByRole('button',{name:'保存'}).click()
    await tab('配色')
    await page.locator('.extras input[type=file]').setInputFiles(file('paper.png','image/png',png))
    await page.locator('.reader-wallpaper').waitFor()
    await tab('页面')
    await page.getByRole('button',{name:'翻页',exact:true}).click()
    await page.getByRole('button',{name:'仿真纸张'}).click()
    await page.locator('.extras input[type=checkbox]').last().check()
    await click('.extras .grid button')
    await page.locator('.extras summary',{hasText:'页眉'}).click()
    await page.locator('.fields button').first().click()
    await page.locator('.app-select-option',{hasText:'书名'}).click()
    if (process.env.E2E_OUT) await page.screenshot({path:process.env.E2E_OUT+'-options.png'})
    await click('.tp-close')
    await page.waitForFunction(() => {
      const r = document.querySelector('foliate-view').renderer
      return r.hasAttribute('paper-turn') && r.heads?.[0]?.textContent === '江南游记' && getComputedStyle(r.getContents()[0].doc.querySelector('p')).color === 'rgb(33, 55, 88)'
    })
    await doc(() => document.querySelector('.nav.next').click())
    await page.waitForFunction(()=>document.querySelector('foliate-view').renderer.page > 1)
    console.log('PASS independent CSS, background, header, tap grid and paper turn')
    if (!mobile) await resize()
    else {
      await swipe(true)
      await settings()
      await tab('页面')
      await page.locator('.extras input[type=checkbox]').first().uncheck()
      await click('.tp-close')
      await page.waitForFunction(() => document.querySelector('foliate-view').renderer.hasAttribute('no-follow'))
      await swipe(false)
      console.log('PASS touch drag with and without following the finger')
    }
    await settings()
    await tab('文字')
    await page.getByRole('button',{name:'竖排',exact:true}).click()
    await page.waitForFunction(()=>document.querySelector('foliate-view').renderer.layoutDirection.vertical)
    await click('.tp-close')
    await doc(()=> { location.hash = '#/library' })
    await page.locator('.new-series').waitFor()
    await open()
    await page.waitForFunction(()=>document.querySelector('foliate-view').renderer.layoutDirection.vertical)
    await settings()
    assert.equal(await page.locator('.book-layout button').getAttribute('aria-checked'),'true')
    await click('.book-layout button')
    await page.waitForFunction(()=>!document.querySelector('foliate-view').renderer.layoutDirection.vertical)
    await page.locator('.reader-wallpaper').waitFor({state:'detached'})
    assert.deepEqual(errors,[])
    console.log('PASS vertical writing, reopen and restore global layout')
  }
} catch (error) {
  if (page.isClosed()) throw error
  console.error(page.url(),(await page.locator('body').innerText()).slice(-500))
  if (process.env.E2E_OUT) await page.screenshot({path:process.env.E2E_OUT+'-fail.png'})
  throw error
} finally { await page.close(); await browser.close() }
