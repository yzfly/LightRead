// 桌面听书面板的语音一行 (离线语音 Kokoro 已去掉, 2026-12-11): 离线只有本机语音, 带不动的电脑没有「离线」,
// 设置里还存着 Kokoro 时自动改掉并告诉读者。原生层用替身 (window.__native)。
// 运行 (桌面界面的预览):
//   npm run build && npx vite preview --port 4173 --strictPort &
//   E2E_BASE=http://localhost:4173 node scripts/e2e-desktop-listen.mjs
//   截图在 E2E_OUT (默认 /tmp/lightread-desktop-listen)
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'

const base = process.env.E2E_BASE || 'http://localhost:4173'
const out = process.env.E2E_OUT || '/tmp/lightread-desktop-listen'
await mkdir(out, { recursive: true })

function installNative() {
  const callbacks = new Map()
  const handlers = {}
  let id = 0
  const MB = 1 << 20
  const native = window.__native = {
    calls: [],
    available: true,
    model: { id: 'qwen3-tts-0.6b-q4', kind: 'tts', size: 727 * MB, installed: false, downloaded: 0, running: false, supported: true, reasons: [], crashed: false, speed: null, gpu: null },
  }
  const emit = (event, payload) => callbacks.get(handlers[event])?.({ event, id: 1, payload })
  window.__TAURI_INTERNALS__ = {
    transformCallback(cb) { const i = ++id; callbacks.set(i, cb); return i },
    unregisterCallback(i) { callbacks.delete(i) },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    async invoke(cmd, args = {}) {
      native.calls.push({ cmd, args })
      const m = native.model
      switch (cmd) {
        case 'plugin:event|listen': handlers[args.event] = args.handler; return ++id
        case 'local_llm_status': return { available: native.available, models: native.available ? [{ ...m }] : [] }
        case 'local_llm_download':
          emit('local-llm-progress', { model: m.id, downloaded: m.size, total: m.size, phase: 'done' })
          Object.assign(m, { installed: true, downloaded: m.size, speed: 3, gpu: false })
          return null
        default: return null
      }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', colorScheme: 'light' })
await ctx.addInitScript(() => {
  localStorage.setItem('lightread-language', 'zh')
  if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 18, ttsEngine: 'edge', language: 'zh', appearance: 'light' }))
})
const p = await ctx.newPage()
p.setDefaultTimeout(10000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const store = fn => p.evaluate(fn)
const engine = () => store(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsEngine)
const setEngine = value => p.evaluate(v => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsEngine = v }, value)
const engines = () => p.locator('.tts-row').filter({ hasText: '语音' }).first().locator('.seg button').allInnerTexts()
const failures = []
const step = async (name, fn) => {
  try { await fn(); console.log(`PASS ${name}`) } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL ${name}`); await p.screenshot({ path: `${out}/fail-${name.replace(/\W+/g, '-')}.png` }).catch(() => {}) }
}

await step('open a book and the listening panel', async () => {
  await p.goto(base + '/#/library')
  const para = Array.from({ length: 10 }, (_, i) => `第${i + 1}段，苏格拉底与格劳孔讨论正义与城邦。这是用来听书的长句子。`).join('\n\n')
  await p.setInputFiles('input[type=file][multiple]', { name: '听书验收.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章 正义\n\n' + para) })
  await p.locator('.book-card').filter({ hasText: '听书验收' }).click()
  await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
  await p.evaluate(installNative)
  await p.locator('button[title="听书"]').first().click()
  await p.getByText('语速', { exact: true }).first().waitFor()
})

await step('this computer offers the offline voice: one 离线 button, no Kokoro pack, no engine name on the button', async () => {
  await p.waitForFunction(() => [...document.querySelectorAll('.seg button')].some(b => b.textContent.trim() === '离线'))
  const list = await engines()
  assert.deepEqual(list.filter(n => n === '离线').length, 1, `engines: ${list}`)
  assert.ok(!list.includes('QwenTTS'), `engines: ${list}`)
  assert.deepEqual(list.slice(0, 2), ['在线', '离线'])
  await p.getByRole('button', { name: '离线', exact: true }).click()
  assert.equal(await engine(), 'qwen')
  assert.equal(await p.getByText(/离线语音包|Kokoro/).count(), 0)
  await p.getByText('实验性功能', { exact: false }).first().waitFor()
  await p.getByText('离线语音还没准备好，先用在线语音朗读。').waitFor()
  await p.screenshot({ path: `${out}/desktop-offline-download.png` })
  await p.getByRole('button', { name: /^下载离线语音（/ }).click()
  await p.getByRole('combobox', { name: '音色' }).or(p.locator('.tts-row [aria-label="音色"]')).first().waitFor()
  assert.equal(await p.getByText('离线语音还没准备好，先用在线语音朗读。').count(), 0)
  await p.screenshot({ path: `${out}/desktop-offline-ready.png` })
})

await step('a saved Kokoro setting becomes the offline voice and the reader is told', async () => {
  await setEngine('local')
  await p.waitForFunction(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsEngine === 'qwen')
  await p.getByText('离线语音已更新', { exact: false }).waitFor()
  await p.screenshot({ path: `${out}/desktop-kokoro-retired.png` })
})

await step('a computer that cannot run the offline voice shows no offline button and falls back to online', async () => {
  await p.evaluate(() => { window.__native.available = false })
  await setEngine('edge')
  // 关了再开, 面板重新读取本机语音的状态
  await p.locator('button[title="听书"]').first().click()
  await p.locator('button[title="听书"]').first().click()
  await p.waitForFunction(() => ![...document.querySelectorAll('.seg button')].some(b => b.textContent.trim() === '离线'))
  const list = await engines()
  assert.ok(list.includes('在线') && list.includes('系统') && list.includes('API'), `engines: ${list}`)
  await setEngine('local')
  await p.waitForFunction(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').ttsEngine === 'edge')
  await p.getByText('这台设备不再提供离线语音', { exact: false }).waitFor()
  await p.screenshot({ path: `${out}/desktop-no-offline.png` })
})

await step('no page errors and no call to a removed native command', async () => {
  assert.deepEqual(errors, [])
  const removed = await p.evaluate(() => window.__native.calls.filter(c => c.cmd.startsWith('local_tts_')).map(c => c.cmd))
  assert.deepEqual(removed, [])
})

await browser.close()
if (failures.length) { console.error(failures.join('\n')); process.exit(1) }
console.log(`ok; screenshots in ${out}`)
