/**
 * App 的宋体 / 楷体 / 得意黑不随安装包分发 (npm run test:app-fonts): 升级前已选宋体的读者在排版面板看到下载提示,
 * 下载出错 / 取消 / 完成, 正文换上思源宋体; 金句卡片选得意黑也就地下载。
 * 字体包用 e2e-mobile-fonts.mjs 的同一批本地文件 (FONT_FIXTURES), 不连网。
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
const p = await browser.newPage({ viewport: { width: 392, height: 872 }, serviceWorkers: 'block' })
p.setDefaultTimeout(20000)
const errors = [], requests = []
p.on('pageerror', e => errors.push(e.message))
let mode = 'normal', release
await p.route('https://gitcode.com/**/reader-fonts-20261018/*', async route => {
  const name = new URL(route.request().url()).pathname.split('/').at(-1)
  requests.push(name)
  if (mode === 'error') return route.fulfill({ status: 503, body: 'controlled unavailable response' })
  if (mode === 'hold') { await new Promise(resolve => { release = resolve }); return route.abort().catch(() => {}) }
  await route.fulfill({ status: 200, contentType: 'application/zip', body: readFileSync(`${resources}/${name}`) })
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
  await p.locator('.book-card').click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  // 升级前选着宋体 (当时字体随 App 打包)
  await settings(s => s.setReaderPreference('fontFamily', '"Songti SC", "Noto Serif SC", SimSun, serif'))
  await p.evaluate(() => document.querySelector('.content')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await p.locator('.dock button').last().click()
  const offer = p.locator('[data-font-offer="思源宋体"]')
  await offer.waitFor()
  assert.match(await offer.innerText(), /宋体需下载「思源宋体」（19\.1 MB）/)
  assert.equal(requests.length, 0, 'showing the offer must not download')
  await p.waitForFunction(stack => getComputedStyle(document.querySelector('foliate-view').renderer.getContents()[0].doc.body).fontFamily === stack, SONGTI)
  assert.equal((await bodyFont()).face, null)
  await offer.scrollIntoViewIfNeeded()
  await shot('1-upgrade-needs-download')
  pass('upgrading with 宋体 selected shows the download offer; text uses system fonts')

  mode = 'error'
  await offer.getByRole('button', { name: '下载', exact: true }).click()
  await offer.getByRole('alert').waitFor()
  await shot('2-error')
  assert.equal((await settings(s => s.customFonts.length)), 0)
  mode = 'hold'
  await offer.getByRole('button', { name: '重试', exact: true }).click()
  await offer.locator('progress').waitFor()
  await offer.getByRole('button', { name: /^取消/ }).click()
  release?.()
  await offer.getByRole('button', { name: '下载', exact: true }).waitFor()
  assert.equal((await settings(s => s.customFonts.length)), 0)
  pass('download error offers retry; cancel returns to the offer without installing')

  mode = 'normal'
  await offer.getByRole('button', { name: '下载', exact: true }).click()
  await offer.waitFor({ state: 'hidden', timeout: 60000 })
  await p.waitForFunction(() => document.querySelector('foliate-view').renderer.getContents().every(({ doc }) => doc.__lrFont?.face.status === 'loaded' && doc.__lrFont.face.family === '思源宋体'))
  assert.match((await bodyFont()).family, /^"?思源宋体"?,/)
  assert.equal(await settings(s => s.readerPrefs.fontFamily), SONGTI, 'the saved preset stays the same')
  await shot('3-songti-installed')
  pass('download applies 思源宋体 to the open chapter; the preset value is unchanged')

  await p.locator('.tp-group[data-section=text] .app-select-trigger').click()
  await p.getByRole('button', { name: '楷体', exact: true }).click()
  await p.locator('[data-font-offer="霞鹜文楷"]').waitFor()
  pass('picking 楷体 offers 霞鹜文楷 in place')
  await p.locator('.tp-close').click()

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
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
