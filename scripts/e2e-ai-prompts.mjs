// 存的提示词 (issue #34) 的浏览器端到端。模型接口由页面内的 fetch 替身回答, 不联网。
//   桌面: npx vite --port 5180 --strictPort                       然后  E2E_BASE=http://localhost:5180 node scripts/e2e-ai-prompts.mjs
//   App:  LIGHTREAD_UI=mobile npx vite --port 5181 --strictPort  然后  E2E_MOBILE=1 E2E_BASE=http://localhost:5181 node scripts/e2e-ai-prompts.mjs
// 检查: 设置「AI 服务」新建提示词 (空着不能存) → 阅读页 AI 对话里点它发出 (发出内容、气泡显示名字)
// → 对话里「＋」把输入框的字带进新建 → 「管理」里修改、排序、删除 (先确认) → 重新载入后还在。
// 截图在 E2E_OUT (默认 ~/.local/state/lightread-ai-prompts/shots)。
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://localhost:5173'
const out = process.env.E2E_OUT || `${homedir()}/.local/state/lightread-ai-prompts/shots`
await mkdir(out, { recursive: true })
const tag = mobile ? 'app' : 'desktop'

const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...(mobile ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 860 } }),
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
})
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) {
    localStorage.setItem('lightread-settings', JSON.stringify({
      version: 18, language: 'zh', ttsEngine: 'system', aiProvider: 'custom', aiBaseUrl: 'https://qa-ai.test/v1', aiModel: 'qa-model',
    }))
  }
  const qa = window.__qa = { requests: [], spoken: [] }
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  Object.defineProperty(window, 'speechSynthesis', { value: {
    getVoices: () => [{ name: 'test', lang: 'zh-CN' }],
    speak(u) { qa.spoken.push(u.text); qa.active = u },
    cancel() { qa.active?.onerror({ error: 'canceled' }); qa.active = null },
    pause() {}, resume() {},
  } })
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input)
    if (!decodeURIComponent(url).includes('qa-ai.test')) return realFetch(input, init)
    qa.requests.push(JSON.parse(init.body))
    if (qa.empty) return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    const enc = new TextEncoder()
    const body = `data: ${JSON.stringify({ choices: [{ delta: { content: '好的，这一章有三个要点。' } }] })}\n\ndata: [DONE]\n\n`
    return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(body)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
})

const p = await ctx.newPage()
p.setDefaultTimeout(15000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `)
  try {
    await fn()
  } catch (e) {
    await p.screenshot({ path: `${out}/${tag}-failed.png` }).catch(() => {})
    console.log('FAILED; page errors:', errors)
    throw e
  }
  console.log('ok')
}
const shot = name => p.screenshot({ path: `${out}/${tag}-${name}.png` })
const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')).aiPrompts)
/** 设置写进 localStorage 后存的提示词名字依次是 names */
const expectSaved = names => p.waitForFunction(
  want => JSON.stringify((JSON.parse(localStorage.getItem('lightread-settings')).aiPrompts ?? []).map(x => x.name)) === JSON.stringify(want),
  names, { timeout: 5000 },
)
const lastUserContent = () => p.evaluate(() => window.__qa.requests.at(-1)?.messages.at(-1)?.content)
const doubleTap = async (x, y) => { await p.touchscreen.tap(x, y); await p.touchscreen.tap(x, y) }
const chips = () => p.locator('.prompt-chips')
const dialog = name => p.getByRole('dialog', { name })

async function fillEditor(name, content) {
  const d = dialog(/新建提示词|修改提示词/)
  await d.locator('#ai-prompt-name').fill(name)
  await d.locator('#ai-prompt-content').fill(content)
  await d.getByRole('button', { name: '保存', exact: true }).click()
  await d.waitFor({ state: 'detached' })
}

async function openChat() {
  if (await p.locator('.bar.top.hidden').count()) {
    if (mobile) await doubleTap(196, 425)
    else { await p.mouse.move(640, 2); await p.waitForTimeout(300) }
  }
  await p.locator('.bar.top button[title="AI 助手"]').click()
  await chips().waitFor()
}

try {
  await step('custom service must return real text and invalidate stale test results', async () => {
    await p.goto(base + (mobile ? '/#/settings?page=ai' : '/#/settings?section=ai'))
    await p.locator('#ai-initial-prompt').fill('LR_QA_INITIAL')
    await p.reload()
    await p.locator('#ai-initial-prompt').waitFor()
    assert.equal(await p.locator('#ai-initial-prompt').inputValue(), 'LR_QA_INITIAL')
    const probe = p.locator('#settings-ai .ai-actions button.btn-primary')
    await p.evaluate(() => { window.__qa.empty = true })
    await probe.click()
    await p.locator('#settings-ai .ai-result.error').waitFor()
    // 2026-12-26: on a phone the message slid 8 px under the button and its first line was cut
    const [button, message] = [await probe.boundingBox(), await p.locator('#settings-ai .ai-result').boundingBox()]
    assert.ok(message.y >= button.y + button.height, `test result overlaps the button: ${message.y} < ${button.y + button.height}`)
    await p.evaluate(() => { window.__qa.empty = false })
    await probe.click()
    await p.locator('#settings-ai .ai-result:not(.error)').waitFor()
    await p.locator('#ai-model').fill('qa-model-changed')
    assert.equal(await p.locator('#settings-ai .ai-result').count(), 0)
    await p.locator('#ai-model').fill('qa-model')
  })

  await step('shared title, split chapter, missing anchors and notes from other books', async () => {
    const result = await p.evaluate(async () => {
      const { readPromptChapter } = await import('/src/services/promptChapter.ts')
      const sections = [
        '<p>OTHER</p><h2 id="a">Title</h2><p>START</p>',
        '<p>MIDDLE</p>',
        '<p>END</p><h2 id="b">Title</h2><p>OTHER</p>',
      ].map(html => ({ createDocument: async () => new DOMParser().parseFromString(html, 'text/html') }))
      const view = {
        book: { sections }, lastLocation: { section: { current: 1 } },
        resolveCFI(cfi) {
          if (cfi === 'epubcfi(stale)') throw Error('stale')
          const index = cfi === 'epubcfi(other)' ? 2 : 1
          return { index, anchor(doc) {
            const r = doc.createRange()
            r.selectNodeContents(doc.querySelector('p:last-child'))
            return r
          } }
        },
      }
      const boundaries = [
        { href: 'one#a', index: 0, anchor: doc => doc.getElementById('a') },
        { href: 'two#b', index: 2, anchor: doc => doc.getElementById('b') },
      ]
      const note = { bookId: 'book', cfi: 'epubcfi(here)', note: 'KEEP' }
      const annotations = [note, { ...note, kind: 'bookmark', note: 'BOOKMARK' },
        { ...note, bookId: 'other', note: 'WRONG_BOOK' }, { ...note, cfi: 'epubcfi(other)', note: 'NEXT' },
        { ...note, cfi: 'epubcfi(stale)', note: 'STALE' }]
      const read = () => readPromptChapter(view, 'book', 'one#a', ['one#a', 'two#b'], boundaries, annotations, new AbortController().signal)
      const good = await read()
      boundaries[1].anchor = () => null
      const missing = await read()
      // Feedback 0a1b7891: an entry that leads nowhere follows this chapter, so only the section on screen is certain
      const nearby = await readPromptChapter(view, 'book', 'one#a', ['one#a', 'gone', 'two#b'], boundaries, annotations, new AbortController().signal)
      return { good, missing, nearby }
    })
    assert.match(result.good.text, /START.*MIDDLE.*END/s)
    assert.doesNotMatch(result.good.text, /OTHER/)
    assert.deepEqual(result.good.notes, ['KEEP'])
    assert.doesNotMatch(result.missing.text, /END|OTHER/)
    assert.deepEqual(result.missing.notes, ['KEEP'])
    assert.deepEqual([result.good.scope, result.nearby.scope, result.nearby.text], ['chapter', 'nearby', 'MIDDLE'])
    assert.deepEqual(result.nearby.notes, ['KEEP'])
  })

  await step('settings → AI: create a prompt (empty fields cannot be saved)', async () => {
    await p.goto(base + (mobile ? '/#/settings?page=ai' : '/#/settings?section=ai'))
    const list = p.getByTestId('ai-prompts')
    await list.scrollIntoViewIfNeeded()
    await list.getByText('还没有存提示词。').waitFor()
    await list.getByRole('button', { name: '新建提示词' }).click()
    const d = dialog('新建提示词')
    assert.equal(await d.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
    await d.locator('#ai-prompt-name').fill('本章要点')
    await d.locator('#ai-prompt-name').blur()
    await d.locator('#ai-prompt-content').focus()
    await d.locator('#ai-prompt-content').blur()
    await d.getByText('请填要发给 AI 的话').waitFor()
    await d.locator('#ai-prompt-content').fill('用三条要点总结这一章，每条不超过 30 字。')
    await shot('editor')
    await d.getByRole('button', { name: '保存', exact: true }).click()
    await d.waitFor({ state: 'detached' })
    await list.getByText('本章要点').waitFor()
    await list.getByRole('button', { name: '新建提示词' }).click()
    await fillEditor('出场人物', '列出这一章出场的人物和他们的关系。')
    await list.scrollIntoViewIfNeeded()
    await shot('settings')
    await expectSaved(['本章要点', '出场人物'])
    const s = await saved()
    assert.ok(s.every(x => typeof x.id === 'string' && x.id))
  })

  await step('reader AI chat: tapping a saved prompt sends its text, bubble shows its name', async () => {
    await p.goto(base + '/#/library')
    const para = Array.from({ length: 80 }, (_, i) => `第${i + 1}段：苏格拉底与色拉叙马霍斯讨论什么是正义。`).join('\n\n')
    await p.setInputFiles('input[type=file][multiple]', { name: '理想国提示词验收.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章 正义\n\n' + para + '\n\n第二章 思辨\n\n' + para.replaceAll('苏格拉底', 'SECOND_BODY')) })
    await p.locator('.book-card').filter({ hasText: '理想国提示词验收' }).click()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.querySelectorAll('p').length > 5)
    await p.evaluate(async () => {
      const storage = await (await import('/src/storage/index.ts')).getStorage()
      const view = document.querySelector('foliate-view')
      const { doc, index } = view.renderer.getContents()[0]
      const bookId = location.hash.split('/').at(-1).split('?')[0]
      const range = doc.createRange()
      for (const [marker, note] of [['苏格拉底', 'FIRST_NOTE'], ['SECOND_BODY', 'SECOND_NOTE']]) {
        const para = [...doc.querySelectorAll('p')].find(el => el.textContent.includes(marker))
        range.selectNodeContents(para.firstChild)
        const cfi = view.getCFI(index, range)
        await storage.addAnnotation({ bookId, cfi, kind: 'highlight', color: 'yellow', text: range.toString(), note, createdAt: Date.now() })
      }
    })
    await p.reload()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.lastLocation?.range)
    await p.waitForTimeout(600)
    await openChat()
    await shot('chat-chips')
    await chips().getByRole('button', { name: '本章要点' }).click()
    const bubble = mobile ? '.aichat-user .aichat-bubble' : '.ai-msg.user .ai-bubble'
    await p.locator(bubble, { hasText: '本章要点' }).waitFor()
    await p.getByText('好的，这一章有三个要点。').waitFor()
    if (mobile) {
      const center = async selector => {
        const box = await p.locator(selector).boundingBox()
        return box.y + box.height / 2
      }
      const offset = await center('.aichat-head button') - await center('.reader-panel-close')
      assert.ok(Math.abs(offset) < 2, 'AI delete and close icon offset ' + offset)
    }
    const request = await lastUserContent()
    assert.match(request, /第80段：苏格拉底/)
    assert.match(request, /FIRST_NOTE/)
    assert.doesNotMatch(request, /SECOND_BODY|SECOND_NOTE/)
    assert.equal(request.split('\n').at(-1), '用三条要点总结这一章，每条不超过 30 字。')
    assert.match(await p.evaluate(() => window.__qa.requests.at(-1).messages[0].content), /LR_QA_INITIAL$/)
    await p.locator('.prompt-source', { hasText: '已附上本章正文' }).filter({ hasText: '1 条笔记' }).waitFor()
    await shot('chat-sent')
  })

  await step('read only the answer, stop and restart, then release the button at the end', async () => {
    const play = p.getByRole('button', { name: '朗读回答', exact: true })
    await play.click()
    await p.waitForFunction(() => !!window.__qa.active)
    assert.deepEqual(await p.evaluate(() => window.__qa.spoken), ['好的，这一章有三个要点。'])
    await shot('answer-speech')
    await p.getByRole('button', { name: '停止朗读', exact: true }).click()
    await p.waitForFunction(() => !window.__qa.active)
    await play.click()
    await p.waitForFunction(() => window.__qa.spoken.length === 2)
    await p.evaluate(() => window.__qa.active.onend())
    await play.waitFor()
  })

  await step('ordinary chat does not replay sources, next invocation follows the reader', async () => {
    const input = mobile ? p.locator('.aichat-composer textarea') : p.locator('.ai-input-row input')
    await input.fill('NORMAL_CHAT')
    await input.press('Enter')
    await p.waitForFunction(() => window.__qa.requests.at(-1).messages.at(-1).content === 'NORMAL_CHAT')
    const ordinary = await p.evaluate(() => JSON.stringify(window.__qa.requests.at(-1)))
    assert.doesNotMatch(ordinary, /FIRST_NOTE|苏格拉底|SECOND_BODY/)
    await p.evaluate(async () => {
      const view = document.querySelector('foliate-view')
      await view.goTo(view.book.toc[1].href)
    })
    await p.waitForFunction(() => document.querySelector('foliate-view').lastLocation.tocItem?.label.includes('思辨'))
    await chips().getByRole('button', { name: '本章要点' }).click()
    await p.waitForFunction(() => window.__qa.requests.at(-1).messages.at(-1).content.includes('SECOND_BODY'))
    const second = await p.evaluate(() => JSON.stringify(window.__qa.requests.at(-1)))
    assert.match(second, /思辨/)
    assert.match(second, /SECOND_NOTE/)
    assert.doesNotMatch(second, /FIRST_NOTE|苏格拉底|NORMAL_CHAT/)
  })

  await step('chat「＋」starts a new prompt from what is typed in the input', async () => {
    const input = mobile ? p.locator('.aichat-composer textarea') : p.locator('.ai-input-row input')
    await input.fill('这一章里有哪些比喻？')
    await chips().getByRole('button', { name: '新建' }).click()
    const d = dialog('新建提示词')
    assert.equal(await d.locator('#ai-prompt-content').inputValue(), '这一章里有哪些比喻？')
    await d.locator('#ai-prompt-name').fill('找比喻')
    await d.getByRole('button', { name: '保存', exact: true }).click()
    await d.waitFor({ state: 'detached' })
    await chips().getByRole('button', { name: '找比喻' }).waitFor()
    await input.fill('')
  })

  await step('manage: edit, reorder, delete (after confirming)', async () => {
    await chips().getByRole('button', { name: '管理' }).click()
    const m = dialog('我的提示词')
    await m.getByRole('button', { name: '修改「出场人物」' }).click()
    const d = dialog('修改提示词')
    assert.equal(await d.locator('#ai-prompt-content').inputValue(), '列出这一章出场的人物和他们的关系。')
    await d.locator('#ai-prompt-name').fill('人物关系')
    await d.getByRole('button', { name: '保存', exact: true }).click()
    await d.waitFor({ state: 'detached' })
    await m.getByText('人物关系').waitFor()
    await m.getByRole('button', { name: '上移' }).nth(2).click()
    await expectSaved(['本章要点', '找比喻', '人物关系'])
    await shot('manage')
    // 先取消: 一条都不少
    await m.getByRole('button', { name: '删除「找比喻」' }).click()
    await dialog('删除提示词').getByRole('button', { name: '取消' }).click()
    await expectSaved(['本章要点', '找比喻', '人物关系'])
    await m.getByRole('button', { name: '删除「找比喻」' }).click()
    await dialog('删除提示词').getByRole('button', { name: '删除', exact: true }).click()
    await expectSaved(['本章要点', '人物关系'])
    await m.getByRole('button', { name: '关闭' }).first().click()
    await m.waitFor({ state: 'detached' })
    assert.deepEqual(await chips().locator('.pc-chip:not(.pc-tool)').allTextContents(), ['本章要点', '人物关系'])
  })

  await step('prompts survive a reload', async () => {
    await p.reload()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
    await openChat()
    assert.deepEqual((await chips().locator('.pc-chip:not(.pc-tool)').allTextContents()).map(s => s.trim()), ['本章要点', '人物关系'])
  })

  assert.deepEqual(errors, [], 'page errors')
  console.log(`ok — screenshots in ${out}`)
} finally {
  await browser.close()
}
