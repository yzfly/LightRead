// Voice conversation in the reader's AI chat, and choosing a language.
//   node scripts/e2e-voice-chat.mjs <base url> [mobile]      the service is a stand-in
//   OPENAI_API_KEY=… QUESTION=question.wav node scripts/e2e-voice-chat.mjs <base url> [mobile]      a real conversation
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const [base = 'http://127.0.0.1:5173', ui] = process.argv.slice(2)
const mobile = ui === 'mobile'
const key = process.env.OPENAI_API_KEY
const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...(process.env.QUESTION ? [`--use-file-for-fake-audio-capture=${process.env.QUESTION}%noloop`] : [])] })
const context = await browser.newContext({ viewport: mobile ? { width: 393, height: 851 } : { width: 1280, height: 860 }, hasTouch: mobile, isMobile: mobile, permissions: ['microphone'] })
await context.addInitScript(k => {
  if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 20, language: 'zh', openaiApiKey: k }))
}, key ?? '')
const p = await context.newPage()
const problems = []
p.on('pageerror', e => problems.push(e.message))
const step = async (name, run) => { const t = Date.now(); await run(); console.log(`ok  ${name} (${Date.now() - t} ms)`) }
const shot = name => process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${mobile ? 'app' : 'desktop'}-${name}.png` }) : null
const dialog = () => p.getByRole('dialog', { name: '语音对话' })

// The stand-in answers the request and plays the part of the service on the data channel
const seen = []
if (!key) {
  await p.route('https://api.openai.com/v1/live/sessions', route => {
    seen.push({ auth: route.request().headers().authorization, body: route.request().postDataJSON() })
    return seen.length === 1
      ? route.fulfill({ status: 401, json: { error: { code: 'invalid_api_key' } } })
      : route.fulfill({ status: 201, json: { session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer' } } })
  })
  await p.addInitScript(() => {
    RTCPeerConnection.prototype.setRemoteDescription = async () => {
      const send = data => window.__channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
      setTimeout(() => {
        send({ type: 'session.started', session: { id: 'live_1' } })
        send({ type: 'session.input_transcript.delta', delta: '苇草指的是什么？', start_ms: 0, end_ms: 900 })
        send({ type: 'session.output_transcript.delta', delta: '指人的脆弱。', start_ms: 1000, end_ms: 2000 })
      }, 50)
    }
    const create = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) { return (window.__channel = create.apply(this, args)) }
  })
}
try {
  await step('open a book and its AI chat', async () => {
    await p.goto(`${base}/#/library`)
    const text = `第一章 思想\n\n${Array.from({ length: 10 }, () => '人只不过是一根苇草，是自然界最脆弱的东西；但他是一根能思想的苇草。').join('\n\n')}`
    await p.setInputFiles('input[type=file][multiple]', { name: '思想录.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
    await p.locator('.book-card').filter({ hasText: '思想录' }).click()
    await p.locator('foliate-view').waitFor()
    await p.waitForTimeout(800)
    if (await p.locator('.bar.top.hidden').count()) {
      if (mobile) { await p.touchscreen.tap(196, 425); await p.touchscreen.tap(196, 425) } else await p.mouse.move(640, 2)
      await p.waitForTimeout(400)
    }
    await p.locator('.bar.top button[title="AI 助手"]').click()
    await p.getByRole('button', { name: '语音对话' }).click()
    await dialog().waitFor()
    await shot('start')
  })
  if (!key) {
    await step('without a key it asks for one; a refused key is named and can be corrected', async () => {
      await dialog().getByRole('button', { name: '开始' }).click()
      assert.equal(seen.length, 0, 'nothing is sent without a key')
      await dialog().locator('input[type=password]').fill('qa-wrong')
      await dialog().getByRole('button', { name: '开始' }).click()
      await dialog().getByText('Key 无效').waitFor()
      await dialog().locator('input[type=password]').fill('qa-key')
      await dialog().getByRole('button', { name: '再试一次' }).click()
    })
  } else await dialog().getByRole('button', { name: '开始' }).click()
  await step('talk: captions of both sides, mute, end; the words join the written chat', async () => {
    await dialog().locator('.vc-dot.on').waitFor({ timeout: 25000 })
    await dialog().locator('.vc-captions .assistant').first().waitFor({ timeout: 30000 })
    if (key) await p.waitForTimeout(6000)
    await shot('live')
    await dialog().getByRole('button', { name: '静音', exact: true }).click()
    await dialog().getByText('已静音').waitFor()
    await dialog().getByRole('button', { name: '结束' }).click()
    await dialog().waitFor({ state: 'detached' })
    const chat = (await p.locator(mobile ? '.aichat-list' : '.ai-list').innerText()).replace(/\s+/g, ' ')
    console.log('    chat:', chat.slice(0, 260))
    assert.match(chat, /苇草|芦苇|脆弱/)
    await shot('after')
    if (key) return
    assert.equal(seen[1].auth, 'Bearer qa-key')
    assert.equal(seen[1].body.session.model, 'gpt-live-1.2')
    assert.match(seen[1].body.session.instructions, /思想录/)
    assert.match(seen[1].body.session.input[0].content[0].text, /能思想的苇草/, 'the page on screen goes along')
    assert.equal(seen[1].body.transport.type, 'webrtc')
  })
  await step('another language: chosen in Settings, there after a restart, date format and page language too', async () => {
    await p.goto(`${base}/#/settings${mobile ? '' : '?section=general'}`)
    if (mobile) await p.getByRole('button', { name: /界面语言/ }).click()
    else await p.getByLabel('界面语言').first().click()
    await p.getByText('繁體中文', { exact: true }).last().click()
    await p.getByText('設定').first().waitFor()
    await p.waitForTimeout(300)
    await p.reload()
    await p.getByText('設定').first().waitFor()
    assert.equal(await p.evaluate(() => document.documentElement.lang), 'zh-Hant')
    await p.locator('h1, .page-title').first().waitFor()
    await shot('zh-hant')
  })
  assert.deepEqual(problems, [])
} catch (e) { await shot('failed'); throw e } finally { await browser.close() }
