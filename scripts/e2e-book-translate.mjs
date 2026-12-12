// 正文翻译 (2026-12-10 用户要求「整本翻译, 随着阅读实时翻译, 也可以一次翻译完整本, 尽可能保留版式」;
// 取代 issue #23 的双语对照) 的浏览器端到端。本机模型的原生命令 (local_llm_*) 用替身, 页面先以网页存储启动,
// 导入书后再装替身 (同 e2e-translate)。
//   E2E_BASE=http://localhost:<端口> node scripts/e2e-book-translate.mjs              (桌面界面, vite dev)
//   E2E_MOBILE=1 E2E_BASE=http://localhost:<端口> node scripts/e2e-book-translate.mjs  (LIGHTREAD_UI=mobile 的 vite dev)
// 检查: 没下载模型时只给下载入口 → 双语: 从当前段起逐段出译文, 粗体 / 斜体 / 链接 / 注释号原样套回 (Hy-MT3),
// 每段一次本机请求、不联网 → 划线位置 (CFI) 不变、译文不能选中 → 仅译文: 原文隐藏但节点不动 → 关掉后正文原样还原
// → 整本: 进度 / 暂停 (不再调模型) / 关掉重开后接着 (状态在本机) / 继续到译完 → 重新载入后全部来自译文库, 不再调模型
// → 只有 Hy-MT2 时说明只出纯文字, 译文不带格式; 划词翻译换目标语言不影响这本书, 在「译成」里换才重翻。
// 显示方式与「译成」按书记, 都在排版面板里改。
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const out = process.env.E2E_OUT || `/tmp/lightread-book-translate-${mobile ? 'app' : 'desktop'}`
await mkdir(out, { recursive: true })

const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...(mobile ? { viewport: { width: 392, height: 850 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 860 } }),
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 14, language: 'zh' }))
})
let network = 0
await ctx.route('**/v1/translate', route => { network++; return route.abort() })

const p = await ctx.newPage()
p.setDefaultTimeout(15000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `)
  try {
    await fn()
  } catch (e) {
    await p.screenshot({ path: `${out}/failed.png` }).catch(() => {})
    console.log('FAILED; page errors:', errors)
    throw e
  }
  console.log('ok')
}
const setSetting = (key, value) => p.evaluate(([k, v]) => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')[k] = v }, [key, value])
const doubleTap = async (x, y) => { await p.touchscreen.tap(x, y); await p.touchscreen.tap(x, y) }

const MT3 = 'hy-mt3-1.8b-q4'
const MT2 = 'hy-mt2-1.8b-q4'
/**
 * 原生层替身: 本机翻译模型 (installed 列出已下载的), 每次生成把原文 (连同占位符) 转成大写并加「〔译〕」当译文,
 * 记下模型与原文。window.__llm.delay 控制每段的耗时。
 */
const installMock = installed => p.evaluate(installed => {
  const callbacks = new Map()
  let id = 0
  const model = (mid, size) => ({ id: mid, kind: 'translate', size, installed: installed.includes(mid), downloaded: installed.includes(mid) ? size : 0, running: false, supported: true, reasons: [], crashed: false, speed: 20, gpu: true })
  const prev = window.__llm
  window.__llm = { calls: prev?.calls ?? [], delay: prev?.delay ?? 30, failOn: prev?.failOn ?? null }
  window.__TAURI_INTERNALS__ = {
    transformCallback(cb) { const i = ++id; callbacks.set(i, cb); return i },
    unregisterCallback(i) { callbacks.delete(i) },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    async invoke(cmd, args) {
      if (cmd === 'plugin:event|listen') return ++id
      // 装上替身后页面也会把排版面板当成桌面版 (取系统字体列表)
      if (cmd.startsWith('list_')) return []
      if (cmd === 'local_llm_status') return { available: true, models: [model('hy-mt2-1.8b-q4', 1133080448), model('hy-mt3-1.8b-q4', 1348432160)] }
      if (cmd === 'local_llm_cancel') return null
      if (cmd === 'local_llm_generate') {
        const source = args.prompt.slice(args.prompt.lastIndexOf('\n\n') + 2)
        window.__llm.calls.push({ model: args.model, prompt: args.prompt, source })
        // 这一段让模型报「太长」(K30 上 1.4 万字的一段)
        if (window.__llm.failOn && source.startsWith(window.__llm.failOn)) { await new Promise(r => setTimeout(r, window.__llm.delay)); throw 'LOCAL_LLM_TOO_LONG' }
        const send = callbacks.get(args.onEvent.id)
        const text = `〔译〕${source.toUpperCase()}`
        const pieces = [text.slice(0, 4), text.slice(4)]
        for (const [index, piece] of pieces.entries()) {
          await new Promise(r => setTimeout(r, window.__llm.delay))
          send({ index, message: { type: 'piece', text: piece } })
        }
        send({ index: pieces.length, message: { type: 'done', tokens: 12, promptTokens: 30, loadMs: 10, promptMs: 10, genMs: 100, gpu: true, cancelled: false } })
        return null
      }
      return null
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}, installed)

const openPanel = async () => {
  if (mobile) {
    if (!(await p.locator('footer.bar.bottom:not(.hidden)').count())) await doubleTap(196, 425)
    await p.locator('.dock button', { hasText: '排版' }).click()
    await p.getByRole('tab', { name: '页面', exact: true }).click()
  } else {
    if (await p.locator('.bar.top.hidden').count()) { await p.mouse.move(640, 2); await p.waitForTimeout(300) }
    await p.locator('button[title="排版设置"]').first().click()
  }
  await p.locator('.settings-pop').waitFor()
}
/** 点浮层外的遮罩收起 (阅读页的 closeOverlays; 桌面宽屏遮罩不显示, 直接派发点击) */
const closePanel = async () => {
  await p.locator('.sheet-scrim').dispatchEvent('click')
  await p.locator('.settings-pop').waitFor({ state: 'detached' })
}
const pop = () => p.locator('.settings-pop')
/** 这本书的显示方式 (按书记, 在排版面板里改) */
const setView = async label => {
  await openPanel()
  await pop().getByRole('group', { name: '翻译', exact: true }).getByRole('button', { name: label, exact: true }).click()
  await closePanel()
}
/** 这本书译成什么 (排版面板的「译成」, 只改这本书) */
const setLang = async lang => {
  await openPanel()
  await pop().getByRole('button', { name: '译成', exact: true }).click()
  await p.locator(`.app-select-option[data-value="${lang}"]`).click()
  await closePanel()
}
const bookRow = () => pop().locator('.tp-portrait').filter({ hasText: '整本翻译' }).first()
const bookStatus = () => bookRow().locator('small').innerText()
const calls = () => p.evaluate(() => window.__llm?.calls ?? [])
const view = 'document.querySelector("foliate-view")'
const doc = `${view}.renderer.getContents()[0].doc`
const spans = () => p.evaluate(`[...${doc}.querySelectorAll('.lr-bilingual')].map(s => ({ text: s.textContent, html: s.innerHTML.replace(/ xmlns(:\\w+)?="[^"]*"/g, ''), pending: s.hasAttribute('data-pending'), failed: s.hasAttribute('data-failed'), last: s === s.parentElement.lastChild, select: getComputedStyle(s).userSelect }))`)
const paragraphTexts = () => p.evaluate(`[...${doc}.querySelectorAll('p,h1,h2')].map(x => x.textContent)`)
const waitReader = () => p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelectorAll('p').length > 5)
/** 第 n 个正文段落里 [2, 9) 的 CFI */
const cfiAt = n => p.evaluate(n => {
  const v = document.querySelector('foliate-view')
  const { doc, index } = v.renderer.getContents()[0]
  const para = [...doc.querySelectorAll('p')].filter(x => x.textContent.trim())[n]
  const text = [...para.childNodes].find(x => x.nodeType === 3 && x.data.length > 9)
  const r = doc.createRange()
  r.setStart(text, 2); r.setEnd(text, 9)
  return v.getCFI(index, r)
}, n)

/** 段落编号 (原文以「章.段」开头) */
const numOf = src => { const m = /^(\d+)\.(\d+)/.exec(src); return m ? Number(m[1]) * 1000 + Number(m[2]) : -1 }
/** 屏上第一段的编号 (阅读页最近一次 relocate 的范围所在或之后的第一段) */
const visibleNum = () => p.evaluate(() => {
  const v = document.querySelector('foliate-view')
  const node = v.lastLocation?.range?.startContainer
  if (!node) return -1
  const doc = node.nodeType === 9 ? node : node.ownerDocument
  const el = [...doc.querySelectorAll('p')].find(x => x.contains(node) || node.compareDocumentPosition(x) & 4)
  const m = /^(\d+)\.(\d+)/.exec(el?.textContent ?? '')
  return m ? Number(m[1]) * 1000 + Number(m[2]) : -1
})
const para = (ch, i) => `${ch}.${i} When *Elizabeth* walked to **Netherfield** she met [Mr. Darcy](#darcy) by the gate.<sup><a href="#n${ch}${i}">${i}</a></sup> It was a fine morning and the fields were wet.`
// 第一章够长 (跳到章中时屏上不是开头那几段), 第二章短
const book = [[1, 40], [2, 8]].map(([ch, n]) => `# Chapter ${ch}\n\n${Array.from({ length: n }, (_, i) => para(ch, i + 1)).join('\n\n')}`).join('\n\n')

try {
  await step('import an English book with inline formatting and open it', async () => {
    await p.goto(base + '/#/library')
    await p.setInputFiles('input[type=file][multiple]', { name: 'Translate QA.md', mimeType: 'text/markdown', buffer: Buffer.from(book) })
    await p.locator('.book-card').filter({ hasText: 'Translate QA' }).click()
    await waitReader()
    await p.waitForTimeout(600)
  })

  const original = await paragraphTexts()
  const cfiBefore = await cfiAt(3)

  await step('no model downloaded: the translate control only offers the download', async () => {
    await installMock([])
    await openPanel()
    const group = pop().getByRole('group', { name: '翻译', exact: true })
    await group.waitFor()
    assert.equal(await group.getByRole('button', { name: '关', exact: true }).getAttribute('aria-pressed'), 'true')
    await group.getByRole('button', { name: '双语对照', exact: true }).click()
    await pop().getByText('正文翻译需要先下载本机翻译模型。').waitFor()
    await pop().getByRole('button', { name: /下载/ }).first().waitFor()
    assert.equal(await bookRow().count(), 0, 'no whole-book control without a model')
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${out}/needs-model.png` })
    assert.equal((await spans()).length, 0)
    assert.equal((await calls()).length, 0)
    await closePanel()
  })

  await step('Hy-MT3 ready, bilingual: follows from the current paragraph, formatting kept, on device only', async () => {
    await p.evaluate(() => { window.__llm = { calls: [], delay: 30, failOn: '1.3 ' } })
    await installMock([MT3, MT2])
    await openPanel() // 面板打开时向原生层问一次模型状态
    await pop().getByText('正文翻译需要先下载本机翻译模型。').waitFor({ state: 'detached' })
    await closePanel()
    await p.waitForFunction(`${doc}.querySelectorAll('.lr-bilingual:not([data-pending])').length >= 4`)
    await p.screenshot({ path: `${out}/bilingual.png` })
    const c = await calls()
    for (const x of c) {
      assert.equal(x.model, MT3, 'whole-book translation asks for Hy-MT3')
      assert.match(x.prompt, /^把下面的文本翻译成中文/)
      assert.ok(!x.source.includes('\n'), 'one paragraph per request')
    }
    assert.match(c[0].source, /^Chapter 1$/, 'starts from the first visible paragraph')
    assert.ok(c.some(x => /<1>Elizabeth<\/1>.*<2>Netherfield<\/2>.*<3>Mr\. Darcy<\/3>.*\{4\}/.test(x.source)), 'formatting travels as placeholders')
    assert.ok(c.every(x => !x.source.startsWith('2.')), 'follow mode stays in the loaded chapter')
    const s = (await spans()).filter(x => !x.pending && !x.failed)
    for (const x of s) {
      assert.equal(x.last, true, 'translation is the paragraph’s last child')
      assert.equal(x.select, 'none', 'translation cannot be selected')
      assert.match(x.text, /^〔译〕/)
    }
    const body = s.find(x => x.text.includes('ELIZABETH'))
    assert.match(body.html, /<em>ELIZABETH<\/em> WALKED TO <strong>NETHERFIELD<\/strong> SHE MET <a href="#darcy">MR\. DARCY<\/a> BY THE GATE\.<sup><a href="#n\d+">\d<\/a><\/sup>/, 'emphasis, link and note mark rendered back into the translation')
    assert.equal(network, 0, 'no online translation')
  })

  await step('one paragraph the model rejects: marked as not translated, sent once, the queue moves on', async () => {
    await p.waitForFunction(`[...${doc}.querySelectorAll('p')].find(x => x.textContent.startsWith('1.3 '))?.querySelector('.lr-bilingual[data-failed]')`)
    await p.waitForFunction(`[...${doc}.querySelectorAll('p')].find(x => x.textContent.startsWith('1.9 '))?.querySelector('.lr-bilingual:not([data-pending]):not([data-failed])')`)
    const sent = (await calls()).filter(x => x.source.startsWith('1.3 ')).length
    assert.equal(sent, 1, 'the failing paragraph is not re-sent in a loop')
    const note = await p.evaluate(`[...${doc}.querySelectorAll('p')].find(x => x.textContent.startsWith('1.3 ')).querySelector('.lr-bilingual').textContent`)
    assert.match(note, /没能翻译/)
    await p.evaluate(() => { window.__llm.failOn = null })
  })

  await step('jump within the loaded section, then a page turn: the queue re-anchors on the paragraph on screen', async () => {
    await p.evaluate(() => { window.__llm.delay = 300 })
    const before = (await calls()).length
    await p.evaluate(`${view}.renderer.goTo({ index: ${view}.renderer.getContents()[0].index, anchor: doc => [...doc.querySelectorAll('p')].find(x => x.textContent.startsWith('1.33 ')) })`)
    await p.waitForTimeout(400)
    const at = await visibleNum()
    assert.ok(at >= 1020, `jumped mid-chapter (first visible ${at})`)
    await p.waitForFunction(n => window.__llm.calls.length >= n + 4, before)
    // 跳转时手头那段 (开头附近) 可能已发出: 从它之后看
    const after = (await calls()).slice(before).map(x => numOf(x.source)).filter(n => n > 0)
    const fresh = after[0] < at ? after.slice(1) : after
    assert.ok(fresh[0] >= at && fresh[0] <= at + 1, `first paragraph translated after the jump is the one on screen (${fresh.slice(0, 4)} vs ${at})`)
    assert.ok(fresh.slice(0, 3).every(n => n >= at), `look-ahead first, earlier paragraphs later (${fresh.slice(0, 3)})`)
    // 真正翻页 (reason page) 同样重新定位
    await p.evaluate(`${view}.next()`)
    await p.waitForTimeout(400)
    const turned = await visibleNum()
    const n0 = (await calls()).length
    await p.waitForFunction(n => window.__llm.calls.length >= n + 2, n0)
    const next = (await calls()).slice(n0).map(x => numOf(x.source))
    assert.ok(next.slice(1).every(n => n >= turned || n < 0), `after a page turn the queue follows the new page (${next} vs ${turned})`)
    await p.evaluate(() => { window.__llm.delay = 30 })
  })

  await step('reopen with the mode on at a saved mid-chapter position: translation starts on screen, not at the chapter start', async () => {
    await p.waitForTimeout(1800) // 进度与译文落盘
    await p.evaluate(() => { window.__llm.delay = 300 })
    await p.reload()
    await waitReader()
    await p.waitForTimeout(600)
    const at = await visibleNum()
    assert.ok(at >= 1020, `reopened mid-chapter (${at})`)
    await installMock([MT3, MT2])
    const before = (await calls()).length
    await openPanel()
    await closePanel()
    // 屏上这段最终有译文 (之前翻过的直接从译文库贴上)
    await p.waitForFunction(`(() => {
      const v = ${view}, node = v.lastLocation?.range?.startContainer
      const doc = node?.nodeType === 9 ? node : node?.ownerDocument
      const el = doc && [...doc.querySelectorAll('p')].find(x => x.contains(node) || node.compareDocumentPosition(x) & 4)
      return !!el?.querySelector('.lr-bilingual:not([data-pending])')
    })()`)
    await p.waitForTimeout(1500)
    // 附近已经翻过时可能一段都不用再翻 (手机单栏, 前面跳转时已预翻到章末); 要翻的话从屏上附近开始。
    // 重开时先按恢复的位置排队, 随后缓存的译文贴上把版面往下推 (手机单栏一屏能挪好几段): 允许差一屏 (6 段),
    // 但不能从章首翻起 (K30 上看到的问题: 屏上第 17 段, 却从第 0 段往下翻)
    const fresh = (await calls()).slice(before).map(x => numOf(x.source))
    assert.ok(fresh.slice(0, 3).every(n => n >= at - 6), `first translations are around the screen, not the chapter start (${fresh.slice(0, 3)} vs ${at})`)
    await p.evaluate(() => { window.__llm.delay = 30 })
    // 回到书首, 后面的步骤按原来的位置继续
    await p.evaluate(`${view}.renderer.goTo({ index: ${view}.renderer.getContents()[0].index })`)
    await p.waitForTimeout(400)
  })

  await step('highlight positions (CFI) unchanged while translations are shown', async () => {
    assert.equal(await cfiAt(3), cfiBefore)
  })

  await step('translation only: originals hidden, nodes untouched; off restores the page exactly', async () => {
    await openPanel()
    await pop().getByRole('group', { name: '翻译', exact: true }).getByRole('button', { name: '仅译文', exact: true }).click()
    await closePanel()
    await p.waitForFunction(`${doc}.querySelectorAll('[data-lr-tr-only]').length >= 4`)
    const shown = await p.evaluate(`(() => {
      const el = ${doc}.querySelector('[data-lr-tr-only] > em').parentElement
      const win = el.ownerDocument.defaultView
      return { sourceSize: win.getComputedStyle(el).fontSize, em: win.getComputedStyle(el.querySelector(':scope > em')).display, tr: parseFloat(win.getComputedStyle(el.lastElementChild).fontSize) }
    })()`)
    assert.deepEqual([shown.sourceSize, shown.em], ['0px', 'none'])
    assert.ok(shown.tr > 8, `translation readable (${shown.tr}px)`)
    await p.screenshot({ path: `${out}/translation-only.png` })
    assert.equal(await cfiAt(3), cfiBefore)
    await setView('关')
    await p.waitForFunction(`!${doc}.querySelector('.lr-bilingual, [data-lr-tr-only]')`)
    assert.deepEqual(await paragraphTexts(), original)
  })

  await step('whole book: progress, pause stops the model, survives closing and reopening the reader', async () => {
    await p.evaluate(() => { window.__llm.delay = 250 })
    const before = (await calls()).length
    await openPanel()
    await bookRow().getByRole('button', { name: '开始', exact: true }).click()
    await p.waitForFunction(() => /已译 [1-9]\d* \/ \d+ 段/.test(document.querySelector('.settings-pop')?.textContent ?? ''))
    // 第一章跟读时已译完 (进度一开始就不为零): 等整本真的开始调模型
    await p.waitForFunction(n => window.__llm.calls.length >= n + 2, before)
    await bookRow().getByRole('button', { name: '暂停', exact: true }).click()
    await p.waitForFunction(() => document.querySelector('.settings-pop')?.textContent?.includes('已暂停'))
    await p.waitForTimeout(400)
    const paused = (await calls()).length
    await p.waitForTimeout(1200)
    assert.equal((await calls()).length, paused, 'no model calls while paused')
    assert.ok(paused > before, 'the run translated something')
    const progress = /已译 (\d+) \/ (\d+) 段/.exec(await bookStatus())
    assert.ok(progress && Number(progress[1]) < Number(progress[2]), `partway: ${progress?.[0]}`)
    await p.screenshot({ path: `${out}/whole-book-paused.png` })
    // 关掉阅读页再打开 (重新载入): 记录在本机, 进度从译文库推出来
    await p.waitForTimeout(1800) // 译文最多 1.5 秒落盘一次
    await p.reload()
    await waitReader()
    await installMock([MT3, MT2])
    await openPanel()
    await p.waitForFunction(() => /已译 \d+ \/ \d+ 段 · 已暂停/.test(document.querySelector('.settings-pop')?.textContent ?? ''))
    const again = /已译 (\d+) \/ (\d+) 段/.exec(await bookStatus())
    assert.deepEqual([again[1], again[2]], [progress[1], progress[2]], 'same progress after reopening')
    await bookRow().getByRole('button', { name: '继续', exact: true }).click()
    await p.waitForFunction(() => document.querySelector('.settings-pop')?.textContent?.includes('整本已译完'), null, { timeout: 90000 })
    const all = (await calls()).map(x => x.source)
    const followed = new Set(all.slice(0, before))
    assert.ok(Number(progress[2]) >= 50, `the run covers both chapters (${progress[2]} paragraphs)`)
    assert.ok(all.slice(before).every(s => !followed.has(s)), 'paragraphs translated while following are not sent again')
    await closePanel()
  })

  await step('cache hit on reload: every paragraph comes from the store, no model calls', async () => {
    await p.reload()
    await waitReader()
    await installMock([MT3, MT2])
    const n = (await calls()).length
    await setView('双语对照')
    await p.waitForFunction(`${doc}.querySelectorAll('.lr-bilingual:not([data-pending])').length >= 8`)
    await p.evaluate(`${view}.renderer.goTo({ index: ${view}.book.sections.length - 1 })`)
    await p.waitForFunction(`[...${doc}.querySelectorAll('.lr-bilingual')].some(s => s.textContent.startsWith('〔译〕2.'))`)
    await p.waitForTimeout(500)
    assert.equal((await calls()).length, n, 'nothing sent to the model')
    await p.screenshot({ path: `${out}/after-reload.png` })
  })

  await step('only Hy-MT2: says formatting is dropped, translations are plain text', async () => {
    await installMock([MT2])
    await openPanel()
    await pop().getByText('只出纯文字', { exact: false }).waitFor()
    await closePanel()
    const n = (await calls()).length
    // 划词翻译换目标语言不影响这本书; 在「译成」里换才是新的译文包, 重新翻
    await setSetting('translateTarget', 'ko')
    await p.waitForTimeout(400)
    assert.equal((await calls()).length, n, 'changing the selection-translation target does not restart this book')
    await setLang('ja')
    await p.waitForFunction(n => window.__llm.calls.length > n + 2, n)
    await p.waitForFunction(`[...${doc}.querySelectorAll('.lr-bilingual:not([data-pending])')].some(s => s.textContent.includes('ELIZABETH'))`)
    const fresh = (await calls()).slice(n)
    for (const x of fresh) {
      assert.equal(x.model, MT2)
      assert.doesNotMatch(x.source, /<\d+>|\{\d+\}/, 'plain text sent to Hy-MT2')
    }
    const html = (await spans()).find(x => x.text.includes('ELIZABETH')).html
    assert.doesNotMatch(html, /<em>|<strong>|<a href="#darcy">/, 'no inline formatting')
    assert.match(html, /<sup><a href="#n\d+">\d<\/a><\/sup>$/, 'note marks kept at the end')
    await setView('关')
    await setSetting('translateTarget', 'auto')
  })

  assert.deepEqual(errors, [])
  console.log(`e2e-book-translate ${mobile ? 'mobile' : 'desktop'}: all passed`)
} finally {
  await browser.close()
}
