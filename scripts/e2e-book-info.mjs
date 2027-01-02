/**
 * 书籍信息 + 删除一本书的阅读记录 (2026-12-11 读者需求).
 *
 * 桌面: 右键书卡 → 菜单「书籍信息」→ 字段齐全、字数统计出来 → 删除阅读记录 (确认框写明书名、时长、天数)
 *       → 阅读记录页不再有这本书、阅读进度保留 → 在阅读记录页逐本删除另一本.
 * App:  书卡「⋯」→ 操作面板「书籍信息」→ 同样的检查, 并在 360 / 393 宽截图.
 *
 * 连接 Vite 开发服务器 (用到 /src/... 动态导入):
 *   npm run dev                                   && E2E_BASE=http://localhost:5173 npm run e2e:book-info
 *   LIGHTREAD_UI=mobile npm run dev               && E2E_MOBILE=1 E2E_BASE=http://localhost:5173 npm run e2e:book-info
 * 截图在 E2E_OUT (默认 /tmp/lightread-book-info/<desktop|app>).
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { zipSync, strToU8 } from 'fflate'

const base = process.env.E2E_BASE || 'http://localhost:5173'
const mobile = process.env.E2E_MOBILE === '1'
const out = process.env.E2E_OUT || `/tmp/lightread-book-info/${mobile ? 'app' : 'desktop'}`
await mkdir(out, { recursive: true })

const TITLE = '字数测试之书'
const TXT_TITLE = 'fox-notes'
/** 两章, 都在「卷一」下: 目录叶子 2 章. 正文 2 × (3 + 50 × 8) = 806 字 */
function chineseEpub() {
  const chapter = (h, id) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>不计入的标题</title><style>p { margin: 0 }</style></head>
<body><h1>${h}</h1>${'<p>天地玄黄宇宙洪荒</p>\n'.repeat(50)}</body></html>`
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:lightread-e2e-book-info</dc:identifier><dc:title>${TITLE}</dc:title><dc:creator>测试作者</dc:creator>
<dc:language>zh</dc:language><dc:publisher>端到端出版社</dc:publisher><dc:date>2001-02-03</dc:date>
<meta property="dcterms:modified">2026-12-11T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
  const nav = `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>nav</title></head>
<body><nav epub:type="toc"><ol><li><a href="c1.xhtml">卷一</a><ol><li><a href="c1.xhtml">第一章</a></li><li><a href="c2.xhtml">第二章</a></li></ol></li></ol></nav></body></html>`
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/c1.xhtml': strToU8(chapter('第一章', 'c1')),
    'OEBPS/c2.xhtml': strToU8(chapter('第二章', 'c2')),
  }))
}

const browser = await chromium.launch({
  ...(process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {}),
})
const errors = []

async function newPage(width) {
  const context = await browser.newContext({
    viewport: mobile ? { width, height: 800 } : { width: 1360, height: 900 },
    hasTouch: mobile,
    isMobile: mobile,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  const p = await context.newPage()
  p.setDefaultTimeout(20000)
  p.on('pageerror', e => errors.push(e.message))
  await p.addInitScript(() => localStorage.setItem('lightread-language', 'zh'))
  return p
}

const step = async (name, fn) => { await fn(); console.log('PASS', name) }

/** 在页面里拿书库 store / storage (App 构建下自动换成 App 的 store) */
const inApp = (p, fn, arg) => p.evaluate(async ([src, a]) => {
  const { useLibrary } = await import('/src/stores/library.ts')
  const { getStorage } = await import('/src/storage/index.ts')
  return (0, eval)(src)(useLibrary(), await getStorage(), a)
}, [fn.toString(), arg])

const chineseEpubBytes = chineseEpub()

async function seed(p) {
  await p.goto(base + '/#/library')
  await p.setInputFiles('input[type=file][multiple]', [
    { name: 'book-info.epub', mimeType: 'application/epub+zip', buffer: chineseEpubBytes },
    { name: `${TXT_TITLE}.txt`, mimeType: 'text/plain', buffer: Buffer.from('The quick brown fox jumps over the lazy dog.\n'.repeat(10)) },
  ])
  await p.locator('.book-card', { hasText: TITLE }).first().waitFor()
  await p.locator('.book-card', { hasText: TXT_TITLE }).first().waitFor()
  return inApp(p, async (lib, s) => {
    await lib.refresh()
    const epub = lib.books.find(b => b.format === 'epub')
    const txt = lib.books.find(b => b.format === 'txt')
    const yesterday = Date.now() - 86_400_000
    await lib.addReadingTime(epub.id, 1800, yesterday)
    await lib.addReadingTime(epub.id, 600)
    await lib.addReadingTime(txt.id, 300)
    await lib.saveProgress(epub.id, 'epubcfi(/6/4!/4/2/1:0)', 0.3)
    await s.updateBook(epub.id, {
      lastReadAt: Date.now(), publisher: '自定义出版社', publishedAt: '2024-01-02',
      isbn: '978-7-0000-0000-0', tags: ['历史', '精选'], doubanRating: 8.7,
    })
    await s.updateBook(txt.id, { author: '测试作者' })
    await lib.refresh()
    return { epub: epub.id, txt: txt.id }
  })
}

const dialog = p => p.getByRole('dialog', { name: TITLE })

async function checkInfo(p, shotName) {
  const d = dialog(p)
  await d.waitFor()
  const length = d.getByTestId('book-info-length')
  await assert.doesNotReject(length.getByText('806 字').waitFor(), '字数出现')
  for (const text of ['测试作者', '阅读进度', '30%', '累计阅读', '40 分钟', '阅读天数', '2 天', '最近阅读', '预计还需',
    '书签 0 · 划线 0 · 笔记 0', '格式', 'EPUB', '文件大小', '目录', '2 章', '语言', '出版社', '端到端出版社',
    '出版日期', '2001-02-03', '加入时间', '删除阅读记录']) {
    await d.getByText(text, { exact: true }).first().waitFor()
  }
  assert.equal(await d.getByText('KB', { exact: false }).count() > 0, true, '文件大小有单位')
  await p.screenshot({ path: `${out}/${shotName}.png`, animations: 'disabled' })
}

async function clearFromInfo(p, ids) {
  const d = dialog(p)
  await d.getByRole('button', { name: '删除阅读记录' }).click()
  const confirm = p.getByRole('dialog', { name: '删除阅读记录' })
  await confirm.waitFor()
  const msg = await confirm.textContent()
  assert.match(msg, new RegExp(`《${TITLE}》`))
  assert.match(msg, /40 分钟/)
  assert.match(msg, /2 天/)
  assert.match(msg, /不能撤销/)
  await p.screenshot({ path: `${out}/confirm.png`, animations: 'disabled' })
  await confirm.getByRole('button', { name: '删除' }).click()
  await p.getByText('已删除阅读记录').first().waitFor()
  await d.getByTestId('book-info-length').waitFor()
  await d.getByText('暂无', { exact: true }).first().waitFor()
  assert.equal(await d.getByRole('button', { name: '删除阅读记录' }).count(), 0, '没有记录了就不再显示删除按钮')
  const book = await inApp(p, (lib, s, id) => s.getBook(id), ids.epub)
  assert.equal(book.readingSeconds, 0)
  assert.equal(book.progress, 0.3, '阅读进度保留')
  assert.equal(book.location, 'epubcfi(/6/4!/4/2/1:0)', '阅读位置保留')
  await p.screenshot({ path: `${out}/after-clear.png`, animations: 'disabled' })
  await p.keyboard.press('Escape')
  await d.waitFor({ state: 'detached' })
}

async function checkStats(p) {
  await p.goto(base + '/#/stats')
  const rows = p.locator('ul.rows li')
  await rows.filter({ hasText: TXT_TITLE }).first().waitFor()
  await rows.first().scrollIntoViewIfNeeded()
  await p.screenshot({ path: `${out}/stats-after.png`, animations: 'disabled' })
  // 「继续阅读」仍可以是这本 (阅读位置保留), 但按时长列出的书里不再有它
  assert.equal(await rows.filter({ hasText: TITLE }).count(), 0, '阅读记录页的书单不再列出删掉记录的书')
  // 阅读记录页逐本删除
  await p.getByRole('button', { name: `删除《${TXT_TITLE}》所有日期的阅读记录` }).first().click()
  const confirm = p.getByRole('dialog', { name: '删除阅读记录' })
  await confirm.waitFor()
  assert.match(await confirm.textContent(), /5 分钟/)
  await confirm.getByRole('button', { name: '删除' }).click()
  await p.getByText('还没有阅读记录').first().waitFor()
}

async function checkTitleAndCover(width) {
  const p = await newPage(width)
  const ids = await seed(p)
  const card = title => p.locator('.book-card', { hasText: title }).first()
  const info = p.getByRole('dialog').filter({ has: p.locator('.book-info') })
  const button = name => info.getByRole('button', { name, exact: true })
  const shot = async state => {
    await p.waitForTimeout(300)
    await p.screenshot({ path: `${out}/${width}-${state}.png`, animations: 'disabled' })
  }
  async function open(title) {
    if (mobile) {
      await card(title).locator('.meta-more').click()
      await p.getByRole('button', { name: '书籍信息' }).click()
    } else {
      await card(title).click({ button: 'right' })
      await card(title).locator('.action.info').click()
    }
    await info.getByText('806 字').waitFor()
  }
  await open(TITLE)
  await shot('info')
  await button('编辑').click()
  const field = info.getByLabel('书名')
  assert.equal(await field.inputValue(), TITLE)
  await shot('edit')
  await field.fill('   ')
  assert.ok(await button('保存').isDisabled())
  await info.getByRole('alert').waitFor()
  await shot('invalid')
  await button('取消').click()
  await button('编辑').click()
  assert.equal(await field.inputValue(), TITLE)
  const name = '山间札记 · 第二卷'
  await field.fill('  ' + name + '  ')
  await button('保存').click()
  await p.getByRole('dialog', { name }).waitFor()
  const cover = info.getByRole('img', { name: '封面' })
  async function pick(label, file) {
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), button(label).click()])
    await chooser.setFiles(file)
    await button('编辑').waitFor()
  }
  await pick('选择封面', 'public/icon-192.png')
  await cover.evaluate(el => el.decode())
  assert.equal(await cover.evaluate(el => el.naturalWidth), 192)
  await pick('更换封面', { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('invalid') })
  await p.getByText('图片读取或保存失败，请换一张图片').first().waitFor()
  await shot('bad-image')
  assert.equal(await cover.evaluate(el => el.naturalWidth), 192)
  await pick('更换封面', 'public/icon-512.png')
  await p.waitForFunction(() => document.querySelector('.book-info img')?.naturalWidth === 512)
  await p.reload()
  await card(name).locator('img').first().evaluate(el => el.decode())
  await card(name).scrollIntoViewIfNeeded()
  await shot('shelf')
  await open(name)
  await cover.evaluate(el => el.decode())
  assert.equal(await cover.evaluate(el => el.naturalWidth), 512)
  await p.evaluate(async () => {
    const settings = (await import('/src/stores/settings.ts')).useSettings()
    settings.appearance = 'dark'
    settings.uiStyle = 'ink'
  })
  await p.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await shot('cover-dark')
  await button('移除封面').click()
  await cover.waitFor({ state: 'detached' })
  await p.reload()
  await open(name)
  assert.equal(await cover.count(), 0)
  await button('编辑').click()
  await shot('edit-dark')
  const meta = await inApp(p, async (lib, s, id) => {
    const b = await s.getBook(id)
    return [b.title, b.hasCover, b.fileName, b.progress, b.location, b.readingSeconds, b.doubanRating,
      Array.from(new Uint8Array(await (await s.getBookFile(id)).arrayBuffer()))]
  }, ids.epub)
  assert.deepEqual(meta, [name, false, 'book-info.epub', 0.3, 'epubcfi(/6/4!/4/2/1:0)', 2400, 8.7, [...chineseEpubBytes]])
  const longName = 'North'.repeat(60)
  await field.fill(longName)
  await button('保存').click()
  await p.getByRole('dialog', { name: longName }).waitFor()
  await shot('long')
  const dialog = p.getByRole('dialog', { name: longName })
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.querySelector('.app-modal-body').clientHeight > 100))
  await button('编辑').click()
  assert.equal(await field.inputValue(), longName)
  await p.context().close()
}

try {
  for (const width of mobile ? [360, 393] : [1360]) {
    await step(`Edit title and cover at ${width}, reload and check the original file`, () => checkTitleAndCover(width))
  }
  if (!mobile) {
    const p = await newPage()
    const ids = await seed(p)
    await step('书架书卡显示书目信息, 点击作者筛选同作者书籍', async () => {
      const card = p.locator('.book-card', { hasText: TITLE }).first()
      await card.getByTestId('book-card-metadata').getByText(/自定义出版社/).waitFor()
      await card.getByTestId('book-card-metadata').getByText(/豆瓣评分 8.7/).waitFor()
      await card.getByRole('button', { name: '测试作者' }).click()
      await p.locator('.book-card').filter({ hasText: TITLE }).waitFor()
      assert.equal(await p.locator('.book-card').count(), 2, '作者筛选保留同作者的两本书')
      await p.locator('input.search').fill('')
    })
    await step('编辑书目信息后列表与存储都保留评分', async () => {
      const card = p.locator('.book-card', { hasText: TITLE }).first()
      await card.click({ button: 'right' })
      await card.locator('.action.info').click()
      const d = dialog(p)
      await d.getByRole('button', { name: '编辑' }).click()
      await d.getByLabel('出版社').fill('新出版社')
      await d.getByLabel('豆瓣评分').fill('9.1')
      await d.getByRole('button', { name: '保存' }).click()
      await d.getByText('9.1/10', { exact: true }).waitFor()
      await p.keyboard.press('Escape')
      await d.waitFor({ state: 'detached' })
      assert.equal(await inApp(p, (lib, s, id) => s.getBook(id), ids.epub).then(book => book.doubanRating), 9.1)
      await p.reload()
      await p.locator('.book-card', { hasText: TITLE }).getByTestId('book-card-metadata').getByText(/新出版社/).waitFor()
      await p.locator('.book-card', { hasText: TITLE }).getByTestId('book-card-metadata').getByText(/豆瓣评分 9.1/).waitFor()
    })
    await step('右键书卡 → 书籍信息: 字段齐全, 字数统计出来', async () => {
      await p.locator('.book-card', { hasText: TITLE }).first().click({ button: 'right' })
      await p.locator('.book-card', { hasText: TITLE }).first().locator('.action.info').click()
      await checkInfo(p, 'desktop-light')
    })
    await step('深色截图', async () => {
      await p.evaluate(async () => { (await import('/src/stores/settings.ts')).useSettings().appearance = 'dark' })
      await p.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
      await p.screenshot({ path: `${out}/desktop-dark.png`, animations: 'disabled' })
      await p.evaluate(async () => { (await import('/src/stores/settings.ts')).useSettings().appearance = 'light' })
    })
    await step('TXT 也能统计 (英文按词)', async () => {
      await p.keyboard.press('Escape')
      await dialog(p).waitFor({ state: 'detached' })
      await p.locator('.book-card', { hasText: TXT_TITLE }).first().click({ button: 'right' })
      await p.locator('.book-card', { hasText: TXT_TITLE }).first().locator('.action.info').click()
      const d = p.getByRole('dialog', { name: TXT_TITLE })
      await d.getByText('90 词', { exact: true }).waitFor()
      await p.keyboard.press('Escape')
      await d.waitFor({ state: 'detached' })
    })
    await step('书籍信息里删除阅读记录: 确认框写明书名、时长、天数; 进度保留', async () => {
      await p.locator('.book-card', { hasText: TITLE }).first().click({ button: 'right' })
      await p.locator('.book-card', { hasText: TITLE }).first().locator('.action.info').click()
      await dialog(p).waitFor()
      await clearFromInfo(p, ids)
    })
    await step('阅读记录页: 不再列出这本; 在页上删除另一本', () => checkStats(p))
  } else {
    for (const width of [360, 393]) {
      const p = await newPage(width)
      const ids = await seed(p)
      await step(`App ${width}: 「⋯」→ 书籍信息`, async () => {
        await p.locator('.book-card', { hasText: TITLE }).first().locator('.meta-more').click()
        await p.getByRole('button', { name: '书籍信息' }).click()
        await checkInfo(p, `app-${width}`)
        await dialog(p).evaluate(el => { el.querySelector('.app-modal-body, .sheet-body, [class*=body]')?.scrollTo(0, 9999) })
        await p.screenshot({ path: `${out}/app-${width}-bottom.png`, animations: 'disabled' })
      })
      if (width === 393) {
        await step('App: 删除阅读记录 → 阅读记录页', async () => {
          await clearFromInfo(p, ids)
          await checkStats(p)
        })
      }
      await p.context().close()
    }
  }
  assert.deepEqual(errors, [], 'no page errors')
  console.log('ALL PASS', out)
} finally {
  await browser.close()
}
