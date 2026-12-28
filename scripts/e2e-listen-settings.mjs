// Opening Settings must not touch a book that is being read aloud (2026-12-26).
// Settings refreshes the on-device model status, which only happens with a native layer, so a stand-in for
// __TAURI_INTERNALS__ answers the speech and model commands. Nothing goes online.
//
//   LIGHTREAD_UI=mobile npm run dev, then E2E_MOBILE=1 E2E_BASE=http://localhost:5173 node scripts/e2e-listen-settings.mjs
//   Without LIGHTREAD_UI and E2E_MOBILE it covers the desktop UI.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const mobile = process.env.E2E_MOBILE === '1'
const base = process.env.E2E_BASE || 'http://127.0.0.1:4173'

function installNative() {
  let id = 0
  const native = window.__native = { status: 0, spoken: [] }
  const wav = () => {
    const rate = 24000, n = rate * 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf)
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)) }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 40 < 20 ? 300 : -300, true)
    return buf
  }
  const model = name => ({ id: name, kind: 'tts', size: 1 << 29, installed: true, downloaded: 1 << 29, running: false, supported: true, reasons: [], crashed: false, speed: 3, gpu: false })
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++id,
    unregisterCallback() {},
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    async invoke(cmd, args = {}) {
      if (cmd === 'plugin:event|listen') return ++id
      if (cmd === 'edge_tts_synthesize' || cmd === 'local_llm_speak') {
        native.spoken.push(args.text)
        await new Promise(r => setTimeout(r, 60))
        // keep: false only fills the cache and answers with a duration
        return args.keep === false ? new Uint32Array([2000]).buffer : wav()
      }
      if (cmd === 'local_llm_status') {
        native.status++
        return { available: true, models: [model('qwen3-tts-0.6b-q4'), model('qwen3-tts-1.7b-q4')] }
      }
      return null
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
let failed = 0
await Promise.all(['edge', 'qwen'].map(async engine => {
  const p = await browser.newPage({
    viewport: mobile ? { width: 392, height: 850 } : { width: 1280, height: 860 },
    locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: mobile, hasTouch: mobile,
  })
  p.setDefaultTimeout(15000)
  await p.addInitScript(() => {
    localStorage.setItem('lightread-language', 'zh')
    localStorage.setItem('lightread-settings', JSON.stringify({ version: 18, ttsEngine: 'edge', language: 'zh' }))
    // The player calls stop() on a source only when it throws scheduled speech away
    window.__dropped = 0
    const stop = AudioBufferSourceNode.prototype.stop
    AudioBufferSourceNode.prototype.stop = function (...args) { window.__dropped++; return stop.apply(this, args) }
  })
  try {
    await p.goto(base + '/#/library')
    const paragraphs = Array.from({ length: 300 }, (_, i) => `第${i + 1}段，苏格拉底与格劳孔讨论正义。格劳孔提出了下一个问题。`)
    await p.setInputFiles('input[type=file][multiple]', {
      name: '设置页听书.txt', mimeType: 'text/plain', buffer: Buffer.from(['第一章 城邦', ...paragraphs].join('\n\n')),
    })
    await p.locator('.book-card').filter({ hasText: '设置页听书' }).click()
    await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
    await p.evaluate(installNative)
    if (mobile) {
      await p.locator('.content').dispatchEvent('click')
      if (!await p.locator('.listen-entry').isVisible()) await p.mouse.click(196, 350)
      await p.locator('.listen-entry').click()
    } else await p.locator('button[title="听书"]').first().click()
    await p.waitForFunction(() => window.__native.status > 0)
    await p.evaluate(engine => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsEngine = engine }, engine)
    if (mobile) await p.locator('button').filter({ hasText: '定时关闭' }).last().click()
    const controls = p.locator('.sleep-controls')
    const minutes = controls.locator('input[type=number]')
    await minutes.fill('23')
    await minutes.blur()
    await controls.locator('.auto-row').click()
    assert.ok(await controls.getByRole('switch').isChecked())
    if (mobile) await p.locator('[data-app-modal] button[aria-label="关闭"]').first().click()
    await p.locator('.tts-play').click()
    await p.waitForFunction(() => window.__native.spoken.length > 3)

    const timer = p.locator('.tts-sleep-badge')
    await timer.waitFor()
    const deadline = await timer.innerText()
    await p.locator('.tts-play').click()
    await p.locator('.tts-play').click()
    assert.equal(await timer.innerText(), deadline)
    await timer.click()
    if (mobile) await p.locator('.toast').filter({ hasText: '已取消定时关闭' }).locator('.message-close').click()
    await p.locator('.tts-play').click()
    await p.locator('.tts-play').click()
    assert.equal(await timer.count(), 0, 'manual cancellation must survive pause/resume')

    const dock = p.locator('.listening-dock')
    const visit = async path => {
      const before = await p.evaluate(() => ({ dropped: window.__dropped, status: window.__native.status }))
      await p.evaluate(h => { location.hash = h }, path)
      await dock.waitFor()
      await p.waitForTimeout(1500)
      const after = await p.evaluate(() => ({ dropped: window.__dropped, status: window.__native.status }))
      return { dropped: after.dropped - before.dropped, refreshed: after.status - before.status }
    }
    assert.equal((await visit('/library')).dropped, 0, 'library')
    const settings = await visit('/settings')
    assert.ok(settings.refreshed > 0, 'Settings no longer refreshes the model status: this test covers nothing')
    assert.equal(settings.dropped, 0, 'Settings threw away the speech that was playing')

    // Same while paused: continuing goes on with the audio that is already there
    await dock.getByRole('button', { name: '暂停' }).click()
    await visit('/library')
    assert.equal((await visit('/settings')).dropped, 0, 'Settings threw away the paused speech')
    await dock.getByRole('button', { name: '继续' }).click()
    await p.waitForTimeout(500)
    assert.equal(await dock.getByRole('button', { name: '暂停' }).count(), 1)

    // A real change of speed still restarts from the current sentence
    const before = await p.evaluate(() => window.__dropped)
    await p.evaluate(() => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsRate = 1.5 })
    await p.waitForFunction(n => window.__dropped > n, before)
    console.log(`PASS ${engine}: Settings leaves playback alone, playing and paused`)
  } catch (error) {
    failed++
    console.error(`FAIL ${engine}: ${error.message}`, p.url(), await p.evaluate(() => ({ status: window.__native?.status, spoken: window.__native?.spoken.length, dropped: window.__dropped })).catch(() => ''))
  } finally {
    await p.close()
  }
}))
await browser.close()
if (failed) process.exit(1)
