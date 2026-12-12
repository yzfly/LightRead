/**
 * App 的宋体 / 楷体 / 得意黑不随安装包分发 (npm run test:app-fonts): 升级前已选宋体的读者打开书时收到一次提示,
 * 点「去下载」到排版面板的下载提示; 下载出错 / 取消 / 与「更多字体」同时下载只下一份 / GitCode 不通时改从 R2 下载,
 * 正文换上思源宋体; 金句卡片选得意黑也就地下载。
 * 字体包用 e2e-mobile-fonts.mjs 的同一批本地文件 (FONT_FIXTURES), 不连网。
 * NO_THROW_IF_ABORTED=1: 页面加载前删掉 AbortSignal.prototype.throwIfAborted (Chrome 100 以前的 WebView), 靠 polyfills.ts 补上。
 *
 *   LIGHTREAD_UI=mobile npx vite --port 5199 &
 *   E2E_BASE=http://localhost:5199 node scripts/e2e-app-fonts.mjs
 */
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'

const base = process.env.E2E_BASE || 'http://localhost:5199'
const resources = process.env.FONT_FIXTURES || '/tmp/lightread-font-resources-20261018'
const out = process.env.SHOTS_DIR || '/tmp/lightread-app-fonts'
mkdirSync(out, { recursive: true })
const SONGTI = '"Songti SC", "Noto Serif SC", SimSun, serif'

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 392, height: 872 }, serviceWorkers: 'block' })
const errors = [], requests = []
const launch = async () => {
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', e => errors.push(e.message))
  return page
}
let p = await launch()
if (process.env.NO_THROW_IF_ABORTED) {
  await context.addInitScript(() => { delete AbortSignal.prototype.throwIfAborted })
  console.log('AbortSignal.prototype.throwIfAborted removed before the app loads')
}
// mode: GitCode (主地址) 怎么回; mirror: R2 (第二个地址) 怎么回。hold: 等 release(下一步的 mode) 再按那个 mode 回
let mode = 'normal', mirror = 'normal', release
const serve = async (route, how) => {
  const name = new URL(route.request().url()).pathname.split('/').at(-1)
  if (how === 'hold') {
    how = await new Promise(resolve => { release = resolve })
    if (how === 'abort') return route.abort().catch(() => {})
  }
  if (how === 'error') return route.fulfill({ status: 503, body: 'controlled unavailable response' })
  if (how === '418') return route.fulfill({ status: 418, body: 'captcha' })
  await route.fulfill({ status: 200, contentType: 'application/zip', body: readFileSync(`${resources}/${name}`) })
}
await context.route('https://gitcode.com/**/reader-fonts-20261018/*', route => {
  requests.push(new URL(route.request().url()).pathname.split('/').at(-1))
  return serve(route, mode)
})
const mirrorRequests = []
await context.route('https://lightread-assets.jiangshu.ai/fonts/**', route => {
  mirrorRequests.push(new URL(route.request().url()).pathname)
  return serve(route, mirror)
})
const settings = fn => p.evaluate(src => (0, eval)(src)(document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')), fn.toString())
const bodyFont = () => p.evaluate(() => {
  const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
  return { family: getComputedStyle(doc.body).fontFamily, face: doc.__lrFont?.face.family ?? null, status: doc.__lrFont?.face.status ?? null }
})
const shot = name => p.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' })
const pass = message => console.log('PASS', message)

try {
  await p.goto(base + '/#/library')
  await p.locator('input[type=file][multiple]').setInputFiles({ name: '字体下载.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章 山水\n\n' + '山光悦鸟性，潭影空人心。理想国中的正义与智慧，值得认真阅读。\n\n'.repeat(80)) })
  // 升级前选着宋体 (当时字体随 App 打包), 升级后第一次打开书
  await settings(s => s.setReaderPreference('fontFamily', '"Songti SC", "Noto Serif SC", SimSun, serif'))
  await p.locator('.book-card').click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  const notice = p.locator('.toast').filter({ hasText: '宋体不再随应用安装' })
  await notice.waitFor()
  assert.match(await notice.innerText(), /宋体不再随应用安装，需下载「思源宋体」（19\.1 MB）/)
  await shot('0-notice-on-open')
  await notice.getByRole('button', { name: '去下载', exact: true }).click()
  assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('lightread.fontNoticeHandled'))), ['source-serif'])
  const offer = p.locator('[data-font-offer="思源宋体"]')
  await offer.waitFor()
  assert.match(await offer.innerText(), /宋体需下载「思源宋体」（19\.1 MB）/)
  assert.equal(requests.length, 0, 'showing the notice and the offer must not download')
  await p.waitForFunction(stack => getComputedStyle(document.querySelector('foliate-view').renderer.getContents()[0].doc.body).fontFamily === stack, SONGTI)
  assert.equal((await bodyFont()).face, null)
  await offer.scrollIntoViewIfNeeded()
  await shot('1-upgrade-needs-download')
  assert.equal(await settings(s => s.readerPrefs.fontFamily), SONGTI, 'the notice leaves the saved preset alone')
  pass('opening a book with 宋体 not downloaded shows one notice; its action opens the download offer')

  mode = 'error'; mirror = 'error'
  await offer.getByRole('button', { name: '下载', exact: true }).click()
  await offer.getByRole('alert').waitFor()
  await shot('2-error')
  assert.equal((await settings(s => s.customFonts.length)), 0)
  assert.equal(mirrorRequests.length, 1, 'the mirror is tried after GitCode fails')
  mode = 'hold'
  await offer.getByRole('button', { name: '重试', exact: true }).click()
  await offer.locator('progress').waitFor()
  await offer.getByRole('button', { name: /^取消/ }).click()
  release?.('abort')
  await offer.getByRole('button', { name: '下载', exact: true }).waitFor()
  assert.equal((await settings(s => s.customFonts.length)), 0)
  assert.equal(mirrorRequests.length, 1, 'a cancelled download does not move on to the mirror')
  pass('download error (both sources) offers retry; cancel returns to the offer without installing')

  // 排版面板的提示和「更多字体」同时下载同一款: 只下一份; 「更多字体」取消自己的等待不影响面板那边; GitCode 418 时改从 R2 下载
  mode = 'hold'; mirror = 'normal'
  const sharedStart = requests.length
  await offer.getByRole('button', { name: '下载', exact: true }).click()
  await offer.locator('progress').waitFor()
  await p.locator('.font-catalog-entry').click()
  const row = p.locator('[data-font-id="source-serif"]')
  await row.locator('progress').waitFor()
  await shot('2b-catalog-shows-download-in-progress')
  await row.getByRole('button', { name: '下载并使用', exact: true }).click()
  await row.getByRole('button', { name: /^取消/ }).click()
  await row.getByRole('button', { name: '下载并使用', exact: true }).waitFor()
  await p.locator('.font-catalog').press('Escape').catch(() => {})
  await p.getByRole('dialog', { name: '更多字体' }).getByRole('button', { name: /关闭|返回/ }).first().click().catch(() => {})
  assert.equal(requests.length, sharedStart + 1, 'one download for both callers')
  release('418')
  await offer.waitFor({ state: 'hidden', timeout: 60000 }).catch(async error => {
    throw new Error(`download did not finish; offer says: ${await offer.innerText().catch(() => '?')}`, { cause: error })
  })
  assert.equal(requests.length, sharedStart + 1, 'no second GitCode download')
  assert.deepEqual(mirrorRequests.slice(1), ['/fonts/source-serif/8bb174cf3db06c11/source-serif-2.003R.zip'])
  mode = 'normal'
  await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getContents().every(({ doc }) => doc.__lrFont?.face.status === 'loaded' && doc.__lrFont.face.family === '思源宋体'))
  assert.match((await bodyFont()).family, /^"?思源宋体"?,/)
  assert.equal(await settings(s => s.readerPrefs.fontFamily), SONGTI, 'the saved preset stays the same')
  await shot('3-songti-installed')
  pass('GitCode 418 falls back to R2; one shared download applies 思源宋体; the preset value is unchanged')

  await p.locator('.tp-group[data-section=text] .app-select-trigger').click()
  await p.getByRole('button', { name: '楷体', exact: true }).click()
  await p.locator('[data-font-offer="霞鹜文楷"]').waitFor()
  pass('picking 楷体 offers 霞鹜文楷 in place')
  await p.locator('.tp-close').click()
  // 同一次启动里再打开书 (这时选着没下载的楷体) 不再提示
  await p.goBack()
  await p.locator('.book-card').click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  await p.waitForTimeout(1500)
  assert.equal(await p.locator('.toast').filter({ hasText: '不再随应用安装' }).count(), 0)
  pass('the notice shows at most once per launch')

  // 金句卡片: 选区 → 金句卡片 → 得意黑
  await p.evaluate(() => {
    const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
    const para = [...doc.querySelectorAll('p')][2]
    const range = doc.createRange()
    range.selectNodeContents(para)
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await p.locator('.highlight-bar').getByRole('button', { name: '金句卡片', exact: true }).click()
  await p.locator('.qc-preview').waitFor()
  const before = requests.length
  await p.locator('.qc-seg').getByRole('button', { name: '宋体', exact: true }).click()
  await p.waitForTimeout(300)
  assert.equal(await p.locator('[data-font-offer]').count(), 0, '思源宋体 is already downloaded')
  await p.locator('.qc-seg').getByRole('button', { name: '得意黑', exact: true }).click()
  const cardOffer = p.locator('[data-font-offer="得意黑"]')
  await cardOffer.waitFor()
  await cardOffer.scrollIntoViewIfNeeded()
  await shot('4-card-needs-download')
  await cardOffer.getByRole('button', { name: '下载', exact: true }).click()
  await cardOffer.waitFor({ state: 'hidden', timeout: 60000 })
  await p.waitForFunction(() => [...document.fonts].some(f => f.family === '得意黑' && f.status === 'loaded'))
  await p.waitForFunction(() => !document.querySelector('.qc-stage.busy'))
  assert.equal(requests.length, before + 1)
  await p.locator('.qc-preview').scrollIntoViewIfNeeded()
  await shot('5-card-smiley-installed')
  for (const name of ['思源宋体', '得意黑']) assert.equal(await p.locator('.qc-seg').getByRole('button', { name, exact: true }).count(), name === '得意黑' ? 1 : 0, `${name} is listed once`)
  pass('quote card 得意黑 downloads in place and renders')

  // 下次启动 (重新载入): 正文选着没下载的楷体 → 提示霞鹜文楷; 点关闭后再启动不再提示
  const openAfterLaunch = async () => {
    await p.close()
    p = await launch()
    await p.goto(base + '/#/library')
    await p.locator('.book-card').click()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  }
  await openAfterLaunch()
  const kaiNotice = p.locator('.toast').filter({ hasText: '楷体不再随应用安装' })
  await kaiNotice.waitFor()
  assert.match(await kaiNotice.innerText(), /霞鹜文楷」（12\.3 MB）/)
  await kaiNotice.getByRole('button', { name: '关闭提示' }).click()
  await openAfterLaunch()
  await p.waitForTimeout(1500)
  assert.equal(await p.locator('.toast').filter({ hasText: '不再随应用安装' }).count(), 0)
  pass('next launch reminds about 楷体; after the reader closes it, it stays quiet')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
