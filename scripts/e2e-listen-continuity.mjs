// E2E_BASE=<vite preview> E2E_MOBILE=1 node scripts/e2e-listen-continuity.mjs
// Step speech one sentence at a time. The browser renders and navigates the actual book.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const browser = await chromium.launch()
const p = await browser.newPage({
  viewport: mobile ? { width: 392, height: 850 } : { width: 1280, height: 860 },
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: mobile, hasTouch: mobile,
})
const errors = []
p.on('pageerror', error => errors.push(error.message))
p.setDefaultTimeout(10000)
await p.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  localStorage.setItem('lightread-settings', JSON.stringify({ version: 18, ttsEngine: 'system', language: 'zh' }))
  const speech = {
    queue: [], current: null, paused: false, spoken: [],
    getVoices: () => [{ name: 'Test', lang: 'zh-CN' }],
    speak(u) { this.queue.push(u); this.advance() },
    advance() {
      if (this.current || this.paused || !this.queue.length) return
      this.current = this.queue.shift()
      this.spoken.push(this.current.text)
      this.current.onstart?.()
    },
    cancel() { this.queue = []; this.current = null; this.paused = false },
    pause() { this.paused = true },
    resume() { this.paused = false; this.advance() },
    finish() { const old = this.current; this.current = null; old?.onend?.(); this.advance() },
  }
  Object.defineProperty(window, 'speechSynthesis', { value: speech })
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
})

try {
  await p.goto((process.env.E2E_BASE || 'http://127.0.0.1:4173') + '/#/library')
  const paragraphs = Array.from({ length: 30 }, (_, i) => `第${i + 1}段，苏格拉底与格劳孔讨论正义。格劳孔提出了下一个问题。`)
  await p.setInputFiles('input[type=file][multiple]', {
    name: '跨页面听书.txt', mimeType: 'text/plain', buffer: Buffer.from(['第一章 城邦', ...paragraphs].join('\n\n')),
  })
  await p.locator('.book-card').filter({ hasText: '跨页面听书' }).click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  const book = p.url()
  const openPlayer = async () => {
    if (mobile) {
      await p.locator('.content').dispatchEvent('click')
      if (!await p.locator('.listen-entry').isVisible()) await p.mouse.click(196, 350)
      await p.locator('.listen-entry').click()
    } else await p.locator('button[title="听书"]').first().click()
  }
  await openPlayer()
  await p.locator('.tts-play').click()
  await p.waitForFunction(() => speechSynthesis.spoken.length === 1)
  if (mobile) await p.locator('.listen-options button').first().click()
  await p.getByRole('button', { name: '30 分钟', exact: true }).click()
  if (mobile) await p.keyboard.press('Escape')
  const timer = p.locator('.tts-sleep-badge')
  assert.match(await timer.innerText(), /剩余 (30:00|29:59).*\d\d:\d\d 停止/)
  await p.waitForFunction(() => document.querySelector('.tts-sleep-badge')?.textContent.includes('29:5'))
  await timer.click()
  await timer.waitFor({ state: 'detached' })
  console.log('PASS countdown and cancellation')
  const route = hash => p.evaluate(h => { location.hash = h }, hash)
  await route('/library')
  const dock = p.locator('.listening-dock')
  await dock.waitFor()
  assert.match(await dock.innerText(), /跨页面听书/)
  await p.evaluate(() => speechSynthesis.finish())
  await p.waitForFunction(() => speechSynthesis.spoken.length === 2)
  await dock.getByRole('button', { name: '暂停' }).click()
  assert.equal(await p.evaluate(() => speechSynthesis.paused), true)
  await route('/settings')
  await dock.getByRole('button', { name: '继续' }).click()
  assert.equal(await p.evaluate(() => speechSynthesis.paused), false)
  await dock.locator('.listening-return').click()
  await p.waitForURL(book)
  await dock.waitFor({ state: 'detached' })
  await p.evaluate(() => speechSynthesis.finish())
  await p.waitForFunction(() => speechSynthesis.spoken.length === 3)
  assert.equal(new Set(await p.evaluate(() => speechSynthesis.spoken)).size, 3)
  await route('/library')
  await dock.getByRole('button', { name: '停止' }).click()
  await dock.waitFor({ state: 'detached' })
  assert.equal(await p.locator('foliate-view').count(), 0)
  assert.equal(await p.evaluate(() => speechSynthesis.current), null)
  const last = await p.evaluate(id => ({
    text: speechSynthesis.spoken.at(-1),
    mark: JSON.parse(localStorage.getItem('lightread-tts-pos:' + id) || 'null'),
  }), book.split('/').at(-1))
  assert.equal(last.mark?.snippet, last.text.trim())
  console.log('PASS library, pause, settings, resume, return, stop and saved sentence')
  await p.locator('.book-card').filter({ hasText: '跨页面听书' }).click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  await openPlayer()
  await p.locator('.tts-play').click()
  await p.waitForFunction(() => speechSynthesis.current)
  if (mobile) await p.locator('.listen-options button').first().click()
  await p.getByRole('button', { name: '15 分钟', exact: true }).click()
  if (mobile) await p.keyboard.press('Escape')
  await p.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 897000
  })
  await p.waitForFunction(() => /00:0[123]/.test(document.querySelector('.tts-sleep-badge')?.textContent ?? ''))
  await p.evaluate(() => {
    document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsRate = 1.5
  })
  await p.waitForFunction(() => speechSynthesis.current?.rate === 1.5)
  assert.equal(await p.locator('.tts-buffering').count(), 0)
  await p.waitForFunction(() => speechSynthesis.paused, null, { timeout: 5000 })
  assert.equal(await timer.count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS timer survives a rate change in the last three seconds')
} catch (error) {
  console.error(p.url(), errors, (await p.locator('body').innerText()).slice(0, 350))
  throw error
} finally {
  await browser.close()
}
