/**
 * 重新打开书停在原处 (2026-12-12 K30 实测: 每打开一次, 保存的位置往后挪一行)。
 * 读到章中间离开, 然后反复「打开 → 不动 → 离开」: 保存的位置 (范围的开头) 一次都不能变, 屏幕上第一行字也不能变。
 * 翻页 / 滚动 / 跨章连续滚动三种排版, 手机视口 (含 K30 的 393×873 @2.75) 与几档字号行距都测。
 *
 *   E2E_BASE=http://localhost:4291 node scripts/e2e-reopen-position.mjs    # 桌面或 App 界面的预览都行
 *   BOOK=/path/书.epub 换书 (默认用内置的中文长文); QUICK=1 只跑每种排版一组
 * 格式兼容语料 (npm run test:format-corpus, 发版关卡) 跑完书后也调用这里的 checkReopenPosition。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { collapse } from 'foliate-js/epubcfi.js'

const REOPENS = 5

/** 内置样书: 一章约两万字的中文长文, 段落长短不一 (长段落跨好几行、跨页) */
export function builtinBook() {
  const sentences = ['苏格拉底说，正义是灵魂的德性，不义是灵魂的邪恶。', '我们昨天下到比雷埃夫斯港，向女神献祭，同时观看赛会。',
    '格劳孔问道：你是愿意看起来正义，还是真正正义？', '一个城邦之所以产生，是因为我们每个人不能单靠自己达到自足。',
    '护卫者的天性必须既温和又刚烈，正如良种的狗对熟人温和、对生人凶猛。', '洞穴里的囚徒只看见火光投在墙上的影子，便以为那就是真实。']
  const para = i => Array.from({ length: 2 + (i * 7) % 9 }, (_, k) => sentences[(i + k) % sentences.length]).join('')
  const chapter = n => `<h1>第${n}卷</h1>` + Array.from({ length: 160 }, (_, i) => `<p>${i + 1}. ${para(i + n)}</p>`).join('')
  const files = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">reopen-position</dc:identifier><dc:title>位置回读</dc:title><dc:language>zh</dc:language></metadata>
      <manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/></spine></package>`),
  }
  for (const [i, part] of ['a', 'b', 'c'].entries())
    files[part + '.xhtml'] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml" lang="zh"><head><title>${part}</title></head><body>${chapter(i + 1)}</body></html>`)
  return { name: '位置回读.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(zipSync(files)) }
}

function fileBook(path) {
  const name = basename(path)
  const mimeType = name.endsWith('.txt') ? 'text/plain' : 'application/epub+zip'
  return { name, mimeType, buffer: readFileSync(path) }
}

const LAYOUTS = {
  paginated: { flow: 'paginated', continuousScroll: false },
  scrolled: { flow: 'scrolled', continuousScroll: false },
  continuous: { flow: 'scrolled', continuousScroll: true },
}

export const REOPEN_CASES = [
  // K30 Pro: 393×873 CSS px, 2.75 倍屏
  { layout: 'continuous', viewport: { width: 393, height: 873 }, scale: 2.75 },
  { layout: 'scrolled', viewport: { width: 393, height: 873 }, scale: 2.75 },
  { layout: 'paginated', viewport: { width: 393, height: 873 }, scale: 2.75 },
  { layout: 'continuous', viewport: { width: 360, height: 800 }, scale: 3, fontSize: 20, lineHeight: 2 },
  { layout: 'scrolled', viewport: { width: 360, height: 800 }, scale: 3, fontSize: 15, lineHeight: 1.5 },
  { layout: 'paginated', viewport: { width: 360, height: 800 }, scale: 3, fontSize: 22, lineHeight: 1.9 },
  { layout: 'continuous', viewport: { width: 393, height: 873 }, scale: 2.75, fontSize: 17, lineHeight: 1.7 },
  { layout: 'paginated', viewport: { width: 393, height: 873 }, scale: 2.75, fontSize: 19, lineHeight: 1.6 },
  // iOS (2026-12-12 模拟器实测): 连续滚动下每打开一次往回挪一行。WebKit 的矩形在 Chromium 里模拟, 见 webkitLineEndRect
  { layout: 'continuous', viewport: { width: 402, height: 874 }, scale: 3, webkitRects: true },
  { layout: 'scrolled', viewport: { width: 402, height: 874 }, scale: 3, webkitRects: true },
]

/**
 * 页面里 (每个 frame 都注入): 模拟 WebKit 的选区矩形。范围从折行处开始时, WebKit 在上一行末尾多报一个零宽矩形,
 * 排在这一行的矩形前面; Chromium 不报。按第一个矩形定位的代码在 iOS 上就落到了上一行。
 */
const webkitLineEndRect = () => {
  const original = Range.prototype.getClientRects
  Range.prototype.getClientRects = function () {
    const rects = Array.from(original.call(this))
    try {
      const { startContainer: node, startOffset: offset } = this
      if (node.nodeType === 3 && offset > 0 && rects.length) {
        const before = node.ownerDocument.createRange()
        before.setStart(node, offset - 1)
        before.setEnd(node, offset)
        const last = original.call(before)[0]
        if (last && last.bottom <= rects[0].top + 1) rects.unshift(new DOMRect(last.right, last.top, 0, last.height))
      }
    } catch { /* 取不到就不加 */ }
    return rects
  }
}

/** 页面里: 屏幕上第一个完整可见的字起的一段文字 (只看屏幕坐标, 不用 foliate 的可见范围) */
const firstOnScreen = () => {
  const view = document.querySelector('foliate-view')
  const vr = view.getBoundingClientRect()
  const box = { l: Math.max(vr.left, 0), t: Math.max(vr.top, 0), r: Math.min(vr.right, innerWidth), b: Math.min(vr.bottom, innerHeight) }
  for (const { doc } of view.renderer.getContents()) {
    const fr = doc.defaultView.frameElement.getBoundingClientRect()
    const inside = r => r.width > 0 && r.left + fr.left >= box.l - 0.5 && r.right + fr.left <= box.r + 0.5
      && r.top + fr.top >= box.t - 0.5 && r.bottom + fr.top <= box.b + 0.5
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    const rg = doc.createRange()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue
      rg.selectNodeContents(n)
      if (![...rg.getClientRects()].some(inside)) continue
      for (let i = 0; i < n.length; i++) {
        rg.setStart(n, i); rg.setEnd(n, i + 1)
        const r = rg.getClientRects()[0]
        if (r && inside(r)) return n.nodeValue.slice(i, i + 24)
      }
    }
  }
  return ''
}

/** 页面里: 这个位置的第一个字在不在屏幕上 (排版变了之后, 读到的那行字还得看得见) */
const startOnScreen = cfi => {
  const view = document.querySelector('foliate-view')
  const vr = view.getBoundingClientRect()
  const { index, anchor } = view.resolveNavigation(cfi)
  const content = view.renderer.getContents().find(x => x.index === index)
  if (!content) return false
  // 位置是一段范围 (可能从段落元素起), 它的第一个非空矩形就是读到的那行
  const r = [...anchor(content.doc).getClientRects()].find(x => x.width > 0 && x.height > 0)
  if (!r) return false
  const fr = content.doc.defaultView.frameElement.getBoundingClientRect()
  return r.left + fr.left >= vr.left - 1 && r.right + fr.left <= vr.right + 1 && r.top + fr.top >= vr.top - 1 && r.bottom + fr.top <= vr.bottom + 1
}

async function waitReader(page) {
  await page.waitForFunction(() => {
    const v = document.querySelector('foliate-view')
    return v?.lastLocation?.cfi && v.renderer?.getContents?.()[0]?.doc?.body
  }, null, { timeout: 30_000 })
  // 字体、排版设置、页眉页脚都落定后才算「打开好了」
  await page.waitForTimeout(1800)
}

async function leave(page, bookTitle) {
  await page.evaluate(() => { location.hash = '#/library' })
  await page.waitForFunction(() => !document.querySelector('foliate-view'))
  await page.waitForTimeout(700)
  return page.evaluate(title => {
    const lib = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('library')
    const b = lib.books.find(x => x.title === title)
    return b ? { location: b.location, progress: b.progress } : null
  }, bookTitle)
}

async function openFromLibrary(page, bookTitle) {
  await page.locator('.book-card').filter({ hasText: bookTitle }).first().click()
  await waitReader(page)
}

/** 一组设置: 读到章中间离开, 再反复打开离开, 返回每次的位置与屏幕首行 */
async function runCase(browser, base, book, c) {
  const context = await browser.newContext({
    viewport: c.viewport, deviceScaleFactor: c.scale, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', locale: 'zh-CN',
  })
  if (c.webkitRects) await context.addInitScript(webkitLineEndRect)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  try {
    await page.goto(base + '/#/library')
    await page.waitForSelector('input[type=file][multiple]', { state: 'attached', timeout: 90_000 })
    await page.evaluate(({ layout, fontSize, lineHeight }) => {
      const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
      for (const [k, v] of Object.entries(layout)) s.setReaderPreference(k, v)
      if (fontSize) s.setReaderPreference('fontSize', fontSize)
      if (lineHeight) s.setReaderPreference('lineHeight', lineHeight)
    }, { layout: LAYOUTS[c.layout], fontSize: c.fontSize, lineHeight: c.lineHeight })
    await page.locator('input[type=file][multiple]').first().setInputFiles(book)
    await page.waitForSelector('.book-card')
    const bookTitle = await page.evaluate(() => {
      const lib = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('library')
      return lib.books[0]?.title
    })
    assert.ok(bookTitle, '书没导入')
    await openFromLibrary(page, bookTitle)
    // 读到第二章中间: 跳过去再往后翻两页 (真正的翻页 / 滚动, 位置该存)
    const beforeTurns = await page.evaluate(async () => {
      const v = document.querySelector('foliate-view')
      await v.goTo(Math.min(1, v.book.sections.length - 1))
      await v.goToFraction(Math.min(0.97, v.lastLocation.fraction + 0.03))
      const cfi = v.lastLocation.cfi
      await v.renderer.next(); await v.renderer.next()
      return cfi
    })
    await page.waitForTimeout(1500)
    const readTo = await page.evaluate(firstOnScreen)
    const first = await leave(page, bookTitle)
    assert.ok(first?.location, '翻页后没有保存位置')
    assert.notEqual(first.location, beforeTurns, '往后翻了两页, 保存的位置没跟着走')
    const seen = [{ location: first.location, text: readTo }]
    for (let i = 0; i < REOPENS; i++) {
      await openFromLibrary(page, bookTitle)
      const text = await page.evaluate(firstOnScreen)
      const saved = await leave(page, bookTitle)
      seen.push({ location: saved.location, text })
    }
    assert.deepEqual(errors, [], `页面报错: ${errors.join(' | ')}`)
    // 跨章连续滚动改字号后会往后跳几行 (修这个问题之前就有, 另案处理), 这里只测翻页和单章滚动
    if (c.layout === 'continuous') return seen
    // 改字号、转屏重排后仍停在读到的那行字上, 新位置照常保存
    await openFromLibrary(page, bookTitle)
    const at = await page.evaluate(() => document.querySelector('foliate-view').lastLocation.cfi)
    await page.evaluate(size => {
      document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').setReaderPreference('fontSize', size)
    }, (c.fontSize ?? 18) + 3)
    await page.waitForTimeout(1500)
    assert.ok(await page.evaluate(startOnScreen, at), `${label(c)}: 改字号后读到的那行字不在屏幕上`)
    await page.setViewportSize({ width: c.viewport.height, height: c.viewport.width })
    await page.waitForTimeout(1500)
    assert.ok(await page.evaluate(startOnScreen, at), `${label(c)}: 转屏后读到的那行字不在屏幕上`)
    const relaid = await leave(page, bookTitle)
    assert.notEqual(relaid.location, at, `${label(c)}: 重排后没有保存新位置`)
    assert.deepEqual(errors, [], `页面报错: ${errors.join(' | ')}`)
    return seen
  } finally {
    await context.close()
  }
}

const label = c => `${c.layout} ${c.viewport.width}×${c.viewport.height}@${c.scale}` +
  (c.fontSize ? ` 字号${c.fontSize}` : '') + (c.lineHeight ? ` 行距${c.lineHeight}` : '') + (c.webkitRects ? ' WebKit 矩形' : '')

/**
 * 位置范围的开头。同一个位置有两种写法: 段落元素的开头 (…/48) 与它第一个文字节点的第 0 个字 (…/48/1:0);
 * 翻到某段正好顶在屏幕上沿时保存的是前一种, 重新打开后报的是后一种 (CI 上的字体度量下出现过), 不算挪动。
 */
const startOf = cfi => collapse(cfi).replace(/\/1:0\)$/, ')')

export async function checkReopenPosition(browser, base, { book = builtinBook(), cases = REOPEN_CASES, log = console.log } = {}) {
  const failures = []
  for (const c of cases) {
    const seen = await runCase(browser, base, book, c)
    // 保存的是屏幕上那一段的范围; 读者停在它的开头, 结尾随屏幕上多露出的半行而变, 不算挪动
    const moved = seen.findIndex(s => startOf(s.location) !== startOf(seen[0].location))
    // 离开时最上面那行可能只露出一半, 重新打开会把它完整摆在顶上, 所以首行只在各次打开之间比
    const textMoved = seen.slice(1).findIndex(s => s.text !== seen[1].text)
    if (process.env.VERBOSE) for (const s of seen) log(`    ${s.location}  「${s.text}」`)
    if (moved < 0 && textMoved < 0) { log(`✓ 重新打开停在原处 ${label(c)}`); continue }
    const detail = seen.map((s, i) => `  ${i === 0 ? '读到' : `第 ${i} 次打开`}: ${s.location} 「${s.text}」`).join('\n')
    log(`✗ 重新打开位置变了 ${label(c)}\n${detail}`)
    failures.push(label(c))
  }
  assert.deepEqual(failures, [], `重新打开后位置变了: ${failures.join('; ')}`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = await import('playwright')
  const base = process.env.E2E_BASE ?? 'http://localhost:4173'
  const book = process.env.BOOK ? fileBook(process.env.BOOK) : builtinBook()
  const cases = process.env.QUICK ? REOPEN_CASES.slice(0, 3) : REOPEN_CASES
  const browser = await chromium.launch()
  try { await checkReopenPosition(browser, base, { book, cases }) }
  finally { await browser.close() }
}
