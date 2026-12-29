/**
 * 翻页落点回归 (issue #30: 翻页动画改由合成线程滑动, scrollLeft 只在结束时写一次)。
 * 横排从左到右 / 从右到左 (阿拉伯文) / 日文竖排三本书, 每本往后连翻 50 页再往回 50 页:
 *   - 每次翻页都用变换动画滑动, 滑动中提交的滚动位置不动 (不在主线程逐帧写滚动)
 *   - 每次都正好落在整页上, 页码按方向变一页 (到章末翻进下一章)
 *   - 落点序列与关掉动画 (直接写滚动位置) 时完全一样, 翻回去回到起点
 * 另测横滑翻页、滑动途中用手指接住。
 *
 *   E2E_BASE=http://localhost:4190 node scripts/e2e-page-turn.mjs     # 桌面或 App 界面的预览都行
 * 格式兼容语料 (npm run test:format-corpus, 发版关卡) 跑完书后也调用这里的 checkPageTurns。
 */
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { pathToFileURL } from 'node:url'

const TURNS = 50

function epub({ id, title, lang, dir, vertical, para }) {
  const body = Array.from({ length: 300 }, (_, i) => `<p>${i} ${para}</p>`).join('')
  const style = vertical ? 'html, body { writing-mode: vertical-rl; }' : ''
  const files = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${id}</dc:identifier><dc:title>${title}</dc:title><dc:language>${lang}</dc:language></metadata>
      <manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine${dir === 'rtl' ? ' page-progression-direction="rtl"' : ''}><itemref idref="a"/><itemref idref="b"/></spine></package>`),
  }
  for (const part of ['a', 'b']) {
    files[part + '.xhtml'] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}"${dir === 'rtl' && !vertical ? ' dir="rtl"' : ''}><head><title>${part}</title><style>${style}</style></head><body>${body}</body></html>`)
  }
  return { name: `${title}.epub`, mimeType: 'application/epub+zip', buffer: Buffer.from(zipSync(files)) }
}

export const PAGE_TURN_BOOKS = [
  { kind: 'ltr', book: epub({ id: 'turn-ltr', title: '翻页落点横排', lang: 'zh', para: '山光悦鸟性，潭影空人心。理想国中的正义与智慧，值得认真阅读。'.repeat(3) }) },
  { kind: 'rtl', book: epub({ id: 'turn-rtl', title: 'اختبار تقليب الصفحات', lang: 'ar', dir: 'rtl', para: 'كان الليل هادئا والمطر يتساقط على أوراق الشجر في الحديقة القديمة. '.repeat(3) }) },
  { kind: 'vertical', book: epub({ id: 'turn-vertical', title: '縦書き翻页', lang: 'ja', dir: 'rtl', vertical: true, para: '庭に出ると、夜の雨が木の葉に残っていた。'.repeat(5) }) },
]

/** 页面里: 当前位置 (章节 / 提交的滚动位置 / 是否正好在整页上) */
const where = () => {
  const r = document.querySelector('foliate-view').renderer
  const rest = r.start % r.size
  return { index: r.getContents()[0]?.index, start: Math.round(r.start), page: r.page, aligned: rest < 0.5 || r.size - rest < 0.5 }
}

/** 页面里: 翻一页, 滑动途中看一眼是不是变换动画、提交的滚动位置有没有动 */
async function turnOnce(forward) {
  const view = document.querySelector('foliate-view')
  const r = view.renderer
  const frame = () => r.getContents()[0]?.doc?.defaultView?.frameElement
  const startBefore = r.start
  const done = forward ? r.next() : r.prev()
  let midSlide = null
  // Crossing a chapter waits for its document. Sample 120 ms into the actual
  // slide, even if decoding the chapter takes longer than that on the runner.
  if (r.hasAttribute('animated')) {
    let finished = false
    done.then(() => { finished = true })
    while (!finished && !frame()?.parentElement?.getAnimations?.().length) {
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    await new Promise(resolve => setTimeout(resolve, 120))
  }
  const el = frame()?.parentElement
  const anims = el?.getAnimations?.() ?? []
  if (anims.length) {
    midSlide = {
      transform: anims.some(a => a.effect?.getKeyframes?.().some(k => String(k.transform ?? '').includes('translate'))),
      committedStill: Math.abs(r.start - startBefore) < 0.5,
      visualMoved: getComputedStyle(el).transform !== 'none',
    }
  }
  await done
  return midSlide
}

async function openBook(page, base, book) {
  await page.goto(base + '/#/library', { waitUntil: 'networkidle' })
  await page.locator('input[type=file][multiple]').setInputFiles(book)
  await page.locator('.book-card').first().click()
  await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.body)
  await page.evaluate(() => {
    const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
    s.setReaderPreference('portraitScroll', false)
    s.setReaderPreference('flow', 'paginated')
  })
  await page.waitForFunction(() => {
    const r = document.querySelector('foliate-view').renderer
    return r.getAttribute('flow') === 'paginated' && r.hasAttribute('animated')
  })
  await page.evaluate(() => document.querySelector('foliate-view').goTo(0))
  await page.waitForTimeout(600)
}

async function run(page, forwardCount) {
  const seq = []
  const slides = []
  for (let i = 0; i < forwardCount * 2; i++) {
    const forward = i < forwardCount
    const before = await page.evaluate(where)
    slides.push(await page.evaluate(turnOnce, forward))
    const after = await page.evaluate(where)
    assert.ok(after.aligned, `第 ${i + 1} 次翻页没落在整页上: ${JSON.stringify(after)}`)
    if (after.index === before.index) assert.equal(after.page, before.page + (forward ? 1 : -1), `第 ${i + 1} 次翻页页码不对: ${JSON.stringify({ before, after })}`)
    else assert.equal(after.index, before.index + (forward ? 1 : -1), `第 ${i + 1} 次翻页跳错章: ${JSON.stringify({ before, after })}`)
    seq.push(after)
  }
  return { seq, slides }
}

// Block the section resource until we have inspected what is still on screen.
async function checkChapterWait(page) {
  const result = await page.evaluate(async () => {
    const r = document.querySelector('foliate-view').renderer
    const sample = () => [r.getContents()[0].index, r.page, r.pages]
    const checks = []
    for (const animated of [false, true]) {
      r.toggleAttribute('animated', animated)
      await r.goTo({ index: 0, anchor: 1 })
      for (const forward of [true, false]) {
        const before = sample()
        const section = r.sections[forward ? 1 : 0]
        const load = section.load
        let during
        section.load = async function (...args) {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          during = sample()
          return load.apply(this, args)
        }
        try { await (forward ? r.next() : r.prev()) }
        finally { section.load = load }
        checks.push({ before, during, after: sample(), forward })
      }
    }
    await r.goTo({ index: 0, anchor: 0 })
    return checks
  })
  for (const { before, during, after, forward } of result) {
    assert.deepEqual(during, before, 'keep showing the current page until the next chapter is ready')
    assert.equal(after[0], forward ? 1 : 0)
    assert.equal(after[1], forward ? 1 : after[2] - 2)
  }
}

export async function checkPageTurns(browser, base, log = console.log) {
  for (const { kind, book } of PAGE_TURN_BOOKS) {
    const context = await browser.newContext({ viewport: { width: 900, height: 700 }, hasTouch: true, serviceWorkers: 'block', locale: 'zh-CN' })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    try {
      await openBook(page, base, book)
      await checkChapterWait(page)
      const start = await page.evaluate(where)
      const animated = await run(page, TURNS)
      const slid = animated.slides.filter(Boolean)
      // 每次翻页都有一个变换动画
      assert.equal(slid.length, TURNS * 2, `${kind}: ${TURNS * 2 - slid.length} 次翻页没有滑动动画`)
      assert.ok(slid.every(s => s.transform && s.visualMoved), `${kind}: 翻页不是变换动画`)
      assert.ok(slid.every(s => s.committedStill), `${kind}: 滑动途中滚动位置被逐帧改写`)
      const back = await page.evaluate(where)
      assert.deepEqual({ index: back.index, start: back.start }, { index: start.index, start: start.start }, `${kind}: 往后 ${TURNS} 页再往回 ${TURNS} 页没回到起点`)
      // 关掉动画 (墨水屏 / 自动翻页时的路径: 直接写滚动位置) 再走一遍, 落点必须一样
      await page.evaluate(() => document.querySelector('foliate-view').renderer.removeAttribute('animated'))
      const instant = await run(page, TURNS)
      assert.deepEqual(animated.seq, instant.seq, `${kind}: 动画翻页与直接写滚动位置的落点不一样`)
      await page.evaluate(() => document.querySelector('foliate-view').renderer.setAttribute('animated', ''))
      if (kind === 'ltr') await checkSwipes(page, context)
      assert.deepEqual(errors, [])
      log(`PASS 翻页落点 ${kind}: ${TURNS} 页往返, 滑动 ${slid.length} 次, 与直接写滚动位置一致`)
    } finally {
      await context.close()
    }
  }
}

/** 横滑: 拖过 40% 松手翻到下一页; 滑动途中手指接住, 页面从当时的位置跟手, 松手后仍落在整页上 */
async function checkSwipes(page, context) {
  const cdp = await context.newCDPSession(page)
  const drag = async (from, to, steps = 8) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: 350, id: 1 }] })
    for (let k = 1; k <= steps; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + (to - from) * k / steps, y: 350, id: 1 }] })
      await page.waitForTimeout(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(700)
  }
  const before = await page.evaluate(where)
  await drag(700, 340)
  const after = await page.evaluate(where)
  assert.ok(after.aligned && after.page === before.page + 1, `横滑没翻到下一页: ${JSON.stringify({ before, after })}`)
  // 翻页滑到一半时手指按下去: 页面停在当时的位置 (不再滑, 也不跳到终点), 松手后照常落到整页上
  const frameLeft = () => page.evaluate(() => document.querySelector('foliate-view').renderer.getContents()[0].doc.defaultView.frameElement.getBoundingClientRect().left)
  const x0 = await frameLeft()
  const size = await page.evaluate(() => document.querySelector('foliate-view').renderer.size)
  await page.evaluate(() => { void document.querySelector('foliate-view').renderer.next() })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 450, y: 350, id: 1 }] })
  // 超过触摸防抖距离 (约 15px) 浏览器才派发 touchmove
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 430, y: 350, id: 1 }] })
  const grabbed = await frameLeft()
  await page.waitForTimeout(400)
  const held = await frameLeft()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(800)
  assert.ok(Math.abs(held - grabbed) < 2, `手指按住后页面还在动: ${grabbed} → ${held}`)
  assert.ok(held < x0 + 2 && held > x0 - size + 2, `手指接住时页面跳到了终点或别处: 起点 ${x0}, 按住 ${held}, 一页 ${size}`)
  assert.ok((await page.evaluate(where)).aligned, '接住后松手没落在整页上')
  // 滑动途中正文重排 (图片 / 字体晚到, 窗口变化): 这一页照样翻过去, 不退回原来那页
  const beforeReflow = await page.evaluate(where)
  await page.evaluate(async () => {
    const r = document.querySelector('foliate-view').renderer
    const done = r.next()
    await new Promise(resolve => setTimeout(resolve, 100))
    r.render()
    await done
    await new Promise(resolve => setTimeout(resolve, 300))
  })
  const afterReflow = await page.evaluate(where)
  assert.ok(afterReflow.aligned && afterReflow.page === beforeReflow.page + 1, `滑动途中重排后没翻到下一页: ${JSON.stringify({ beforeReflow, afterReflow })}`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch()
  try {
    await checkPageTurns(browser, process.env.E2E_BASE ?? 'http://localhost:4173')
  } finally {
    await browser.close()
  }
}
