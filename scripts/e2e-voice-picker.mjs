// App 听书的音色选择面板 (src/mobile/components/VoicePickerSheet.vue) 逐级点击验收。
// 入口树见文件末尾 TREE; 每个节点都要点到, 在 360 / 393 / 430 宽、浅色 / 深色下截图并检查:
// 面板不横向溢出、可点的控件至少 44px 高、说明文字不超过两行、返回键只退一级、选择写进设置。
// 原生层 (在线 / 离线 / API 语音、模型下载) 由 __TAURI_INTERNALS__ 替身代替, 不联网。
//
//   TAURI_ENV_PLATFORM=android npm run build && TAURI_ENV_PLATFORM=android npx vite preview --port 4188 --strictPort &
//   E2E_BASE=http://localhost:4188 npm run e2e:voice-picker
//   WIDTHS=393 THEMES=light 只跑一种; 截图在 E2E_OUT (默认 /tmp/lightread-voice-ui/shots)
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'

const base = process.env.E2E_BASE || 'http://localhost:4188'
const out = process.env.E2E_OUT || '/tmp/lightread-voice-ui/shots'
const widths = (process.env.WIDTHS || '360,393,430').split(',').map(Number)
const themes = (process.env.THEMES || 'light,dark').split(',')
await mkdir(out, { recursive: true })

const PDF = (() => {
  const body = 'BT /F1 18 Tf 72 700 Td (Listening test page with enough words to read aloud.) Tj ET'
  return `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length ${body.length} >> stream
${body}
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R /Size 6 >>
%%EOF`
})()

/** 原生层替身: 状态放在 window.__native, 测试里改它来造出各种状态 */
function installNative() {
  const callbacks = new Map()
  const handlers = {}
  let id = 0
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const MB = 1 << 20
  const native = window.__native = {
    calls: [],
    kokoro: { installed: false, crashed: false, total: 350 * MB, downloaded: 0, failNext: false, deviceOk: true },
    model: { id: 'qwen3-tts-0.6b-q4', kind: 'tts', size: 708 * MB, installed: false, downloaded: 0, running: false, supported: true, reasons: [], crashed: false, speed: null, gpu: null },
  }
  const emit = (event, payload) => callbacks.get(handlers[event])?.({ event, id: 1, payload })
  window.__TAURI_INTERNALS__ = {
    transformCallback(cb) { const i = ++id; callbacks.set(i, cb); return i },
    unregisterCallback(i) { callbacks.delete(i) },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    async invoke(cmd, args = {}) {
      const { onEvent: _ignored, ...rest } = args
      native.calls.push({ cmd, args: rest })
      const k = native.kokoro, m = native.model
      switch (cmd) {
        case 'plugin:event|listen': handlers[args.event] = args.handler; return ++id
        case 'edge_tts_synthesize': case 'local_tts_synthesize': case 'cloud_tts_synthesize': await wait(80); return new ArrayBuffer(8)
        case 'local_tts_status': return { installed: k.installed, crashed: k.crashed }
        case 'local_tts_download_state': return { running: false, downloaded: k.downloaded, total: k.total, phase: 'idle' }
        case 'local_tts_device_check': return k.deviceOk ? { ok: true, reasons: [] } : { ok: false, reasons: ['内存不足 4 GB'] }
        case 'local_tts_download': {
          for (const part of [0.2, 0.5]) {
            k.downloaded = Math.round(k.total * part)
            emit('local-tts-progress', { downloaded: k.downloaded, total: k.total, phase: 'downloading' })
            await wait(250)
          }
          if (k.failNext) { k.failNext = false; throw new Error('网络中断') }
          emit('local-tts-progress', { downloaded: k.total, total: k.total, phase: 'done' })
          k.installed = true
          return null
        }
        case 'local_tts_remove': k.installed = false; k.downloaded = 0; return null
        case 'local_tts_clear_crash': k.crashed = false; return null
        case 'local_llm_status': return { available: true, models: [{ ...m }] }
        case 'local_llm_download': {
          m.running = true
          for (const part of [0, 0.4, 0.8, 1]) {
            m.downloaded = Math.round(m.size * part)
            emit('local-llm-progress', { model: m.id, downloaded: m.downloaded, total: m.size, phase: part === 1 ? 'done' : 'downloading' })
            await wait(250)
          }
          Object.assign(m, { running: false, installed: true, speed: 3, gpu: false })
          return null
        }
        case 'local_llm_clear_crash': m.crashed = false; return null
        case 'local_llm_remove': Object.assign(m, { installed: false, downloaded: 0, speed: null }); return null
        default: return null
      }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

const failures = []
for (const width of widths) {
  for (const theme of themes) {
    const tag = `${width}-${theme}`
    const browser = await chromium.launch()
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', colorScheme: theme })
    await ctx.addInitScript(theme => {
      localStorage.setItem('lightread-language', 'zh')
      if (!localStorage.getItem('lightread-settings')) localStorage.setItem('lightread-settings', JSON.stringify({ version: 14, ttsEngine: 'edge', language: 'zh', appearance: theme }))
      const speech = { getVoices: () => [{ name: 'QA 中文女声', lang: 'zh-CN', default: true }, { name: 'QA English', lang: 'en-US', default: false }], addEventListener() {}, removeEventListener() {}, speak() {}, cancel() {}, pause() {}, resume() {} }
      Object.defineProperty(window, 'speechSynthesis', { value: speech, configurable: true })
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
    }, theme)
    const p = await ctx.newPage()
    p.setDefaultTimeout(10000)
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    const settings = () => p.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').$state)
    const native = () => p.evaluate(() => window.__native)
    const sheet = p.locator('.app-modal').last()
    const title = () => sheet.locator('h2').innerText()
    const shot = name => p.screenshot({ path: `${out}/${tag}-${name}.png` })
    const tab = name => sheet.getByRole('tab', { name, exact: true })
    /** 面板不横向溢出; 可点的控件 ≥ 44px; 说明文字最多两行 */
    const audit = async name => {
      const r = await sheet.evaluate(el => {
        const body = el.querySelector('.app-modal-body')
        const small = [...el.querySelectorAll('button, input, [role=tab]')]
          .filter(b => b.getClientRects().length && !b.closest('[hidden]'))
          .map(b => ({ h: b.getBoundingClientRect().height, text: (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 24) }))
          .filter(b => b.h < 43.5)
        const long = [...el.querySelectorAll('.vp-desc, .vp-note, .vp-state p, .mp-note, .local-pack-note')]
          .filter(n => n.getClientRects().length)
          .map(n => { const cs = getComputedStyle(n); return { lines: Math.round((n.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight)), text: n.textContent.trim().slice(0, 30) } })
          .filter(n => n.lines > 2)
        const clipped = [...el.querySelectorAll('.vp-name, .vp-tab, .vp-option span, .btn')]
          .filter(n => n.getClientRects().length && n.scrollWidth > n.clientWidth + 1)
          .map(n => n.textContent.trim().slice(0, 24))
        return { overflow: body.scrollWidth - body.clientWidth, sheetRight: el.getBoundingClientRect().right, vw: innerWidth, small, long, clipped }
      })
      const problems = []
      if (r.overflow > 1 || r.sheetRight > r.vw + 1) problems.push(`horizontal overflow ${r.overflow}px`)
      if (r.small.length) problems.push(`small targets ${JSON.stringify(r.small)}`)
      if (r.long.length) problems.push(`copy over two lines ${JSON.stringify(r.long)}`)
      if (r.clipped.length) problems.push(`clipped text ${JSON.stringify(r.clipped)}`)
      if (problems.length) failures.push(`[${tag}] ${name}: ${problems.join('; ')}`)
      await shot(name)
    }
    const step = async (name, fn) => {
      try { await fn(); console.log(`PASS [${tag}] ${name}`) } catch (e) { failures.push(`[${tag}] ${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL [${tag}] ${name}`); await shot(`fail-${name.replace(/\W+/g, '-')}`).catch(() => {}) }
    }
    /** 每种性别最多 6 个 (已保存的音色不在短名单里时可多一行, 此时标出) */
    const capCheck = async (what, extra = 0) => {
      const n = await sheet.evaluate(el => [...el.querySelectorAll('.vp-group')].map(h => ({ h: h.textContent.trim(), n: h.nextElementSibling?.querySelectorAll('.vp-row').length ?? 0 })).filter(g => g.h === '女声' || g.h === '男声'))
      for (const g of n) assert.ok(g.n >= 1 && g.n <= 6 + extra, `${what}: ${g.h} shows ${g.n}`)
    }
    const openSheet = async () => {
      await p.locator('.listen-options button').filter({ hasText: '音色' }).click()
      await sheet.getByRole('tablist').waitFor()
    }
    const closeSheet = async () => { await sheet.getByRole('button', { name: '关闭', exact: true }).click(); await p.locator('.vp').waitFor({ state: 'detached' }) }

    await step('L1 listening panel shows the current voice', async () => {
      await p.goto(base + '/#/library')
      const para = Array.from({ length: 10 }, (_, i) => `第${i + 1}段，苏格拉底与格劳孔讨论正义与城邦。这是用来听书的长句子。`).join('\n\n')
      await p.setInputFiles('input[type=file][multiple]', { name: '音色验收.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章 正义\n\n' + para) })
      await p.locator('.book-card').filter({ hasText: '音色验收' }).click()
      await p.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
      await p.evaluate(installNative)
      await p.waitForTimeout(300)
      if (!(await p.locator('.listen-entry').isVisible())) await p.mouse.click(width / 2, 400)
      await p.locator('.listen-entry').click()
      const entry = p.locator('.listen-options button').filter({ hasText: '音色' })
      await entry.waitFor()
      assert.match(await entry.innerText(), /曉臻 · 在线/)
      await shot('L1-panel')
    })

    await step('L2 sheet: four sources, online voices grouped, pick and preview', async () => {
      await openSheet()
      assert.equal(await title(), '音色')
      assert.deepEqual(await sheet.getByRole('tab').allInnerTexts(), ['在线', '离线', '系统', 'API'])
      assert.equal(await tab('在线').getAttribute('aria-selected'), 'true')
      for (const g of ['女声', '男声']) await sheet.getByRole('heading', { name: g, exact: true }).waitFor()
      await capCheck('online')
      await audit('L2-edge')
      await sheet.getByRole('radio', { name: /晓晓/ }).click()
      assert.equal((await settings()).edgeVoice, 'zh-CN-XiaoxiaoNeural')
      assert.equal(await sheet.getByRole('radio', { name: /晓晓/ }).getAttribute('aria-checked'), 'true')
      await sheet.getByRole('button', { name: '试听云希', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'edge_tts_synthesize' && c.args.voice === 'zh-CN-YunxiNeural'))
      await audit('L2-edge-selected')
    })

    await step('L2 offline: download fails, resumes, then voices appear and are used', async () => {
      await p.evaluate(() => { window.__native.kokoro.failNext = true })
      await tab('离线').click()
      await sheet.getByText('不联网也能听').waitFor()
      assert.equal(await sheet.getByRole('button', { name: '标准', exact: true }).getAttribute('aria-pressed'), 'true', 'offline opens on the standard pack')
      await audit('L2-local-download')
      await sheet.getByRole('button', { name: /下载离线语音包/ }).click()
      await sheet.getByRole('progressbar').waitFor()
      await audit('L2-local-progress')
      await sheet.getByRole('button', { name: /继续下载/ }).waitFor()
      await audit('L2-local-failed')
      await sheet.getByRole('button', { name: /继续下载/ }).click()
      await sheet.getByRole('radio', { name: /女声 001/ }).waitFor()
      assert.equal((await settings()).ttsEngine, 'local', 'finished download switches to offline')
      await capCheck('offline standard')
      await audit('L2-local-list')
      await p.evaluate(() => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').localVoiceId = 90 })
      await sheet.getByRole('radio', { name: /男声 066/ }).waitFor()
      assert.equal(await sheet.getByRole('radio', { name: /男声 066/ }).getAttribute('aria-checked'), 'true', 'a saved voice outside the shortlist stays visible and selected')
      await capCheck('offline standard with a saved voice outside the list', 1)
      await audit('L2-local-saved-extra')
      await sheet.getByRole('radio', { name: /男声 010/ }).click()
      assert.equal((await settings()).localVoiceId, 59)
      await sheet.getByRole('button', { name: '试听男声 010', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'local_tts_synthesize' && c.args.sid === 59))
      await sheet.getByRole('radio', { name: /Maple/ }).waitFor()
      await audit('L2-local-english')
    })

    await step('L3 offline: delete asks first, then falls back to online', async () => {
      await sheet.getByRole('button', { name: '删除', exact: true }).click()
      const confirm = p.getByRole('alertdialog').or(p.getByRole('dialog').filter({ hasText: '删除离线语音包' }))
      await confirm.waitFor()
      await shot('L3-local-delete-confirm')
      await confirm.getByRole('button', { name: '删除', exact: true }).click()
      await sheet.getByRole('button', { name: /下载离线语音包/ }).waitFor()
      assert.equal((await settings()).ttsEngine, 'edge', 'listening falls back to online')
      assert.equal(await tab('离线').getAttribute('aria-selected'), 'true', 'the offline page stays open so the pack can be downloaded again')
      assert.ok(await tab('在线').locator('.vp-tab-dot').count(), 'the dot marks online as the source in use')
    })

    await step('L2 on-device: experimental label, download, voices, fallback and crash', async () => {
      assert.equal(await sheet.getByRole('tab', { name: 'QwenTTS' }).count(), 0, 'QwenTTS has no tab of its own')
      await sheet.getByRole('button', { name: 'QwenTTS', exact: true }).click()
      assert.equal(await tab('离线').getAttribute('aria-selected'), 'true', 'QwenTTS lives under offline')
      await sheet.getByText('实验性功能', { exact: false }).first().waitFor()
      await audit('L2-qwen-download')
      await sheet.getByRole('button', { name: /^下载（/ }).click()
      await sheet.getByRole('radio', { name: '男声' }).waitFor()
      assert.equal((await settings()).ttsEngine, 'qwen', 'finished download switches to on-device')
      assert.ok(await tab('离线').locator('.vp-tab-dot').count(), 'the dot sits on offline while QwenTTS is in use')
      assert.equal(await tab('在线').locator('.vp-tab-dot').count(), 0)
      await sheet.getByText('实验性功能', { exact: true }).waitFor()
      await sheet.getByRole('radio', { name: '男声' }).click()
      assert.equal((await settings()).qwenVoice, 'male')
      await audit('L2-qwen-ready')
      await closeSheet()
      assert.match(await p.locator('.listen-options button').filter({ hasText: '音色' }).innerText(), /男声 · QwenTTS/)
      await p.evaluate(() => { window.__native.model.crashed = true })
      await openSheet()
      await sheet.getByText('上次用本机语音时应用意外退出', { exact: false }).waitFor()
      assert.equal(await sheet.getByText('本机语音还不能用，朗读暂时用在线语音。').count(), 0, 'crash note already says it, no second note')
      await audit('L2-qwen-crashed')
      await sheet.getByRole('button', { name: '再试一次', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'local_llm_clear_crash'))
      await closeSheet()
      await p.evaluate(() => { Object.assign(window.__native.model, { installed: false, downloaded: 0, supported: false, reasons: ['内存不足 6 GB'] }) })
      await openSheet()
      await tab('离线').click()
      await sheet.getByRole('button', { name: /下载离线语音包/ }).waitFor()
      assert.equal(await sheet.getByRole('button', { name: 'QwenTTS', exact: true }).count(), 0, 'unsupported and not installed: no switch, no QwenTTS section')
      await shot('L2-qwen-unsupported-hidden')
      await closeSheet()
      await p.evaluate(() => { Object.assign(window.__native.model, { supported: true, reasons: [] }) })
      await openSheet()
      await p.waitForFunction(() => document.querySelector('.vp-tab.active')?.textContent.trim() === '离线' && document.querySelector('.vp-seg-btn[aria-pressed=true]')?.textContent.trim() === 'QwenTTS')
      await sheet.getByText('本机语音还不能用，朗读暂时用在线语音。').waitFor()
      assert.match(await p.locator('.listen-options button').filter({ hasText: '音色' }).innerText(), /· 在线/, 'summary tells the truth while falling back')
      await audit('L2-qwen-fallback')
    })

    await step('L2 system: auto plus device voices', async () => {
      await tab('系统').click()
      await sheet.getByRole('radio', { name: /自动/ }).waitFor()
      await sheet.getByRole('radio', { name: /QA 中文女声/ }).click()
      const s = await settings()
      assert.deepEqual([s.ttsEngine, s.ttsVoice], ['system', 'QA 中文女声'])
      await audit('L2-system')
    })

    await step('L2 API without a key: voice tap leads to settings, back returns one level', async () => {
      await tab('API').click()
      await sheet.getByText('还没填 Key', { exact: false }).waitFor()
      assert.ok(await sheet.getByRole('button', { name: /^试听/ }).first().isDisabled(), 'preview needs a key')
      await capCheck('API')
      await audit('L2-cloud-nokey')
      await sheet.getByRole('radio').first().click()
      await p.waitForFunction(() => document.querySelector('.app-modal:last-of-type h2, .app-modal h2')?.textContent === 'API 设置')
      await audit('L3-cloud-settings')
      await sheet.getByRole('button', { name: '返回', exact: true }).click()
      assert.equal(await title(), '音色')
      assert.equal(await tab('API').getAttribute('aria-selected'), 'true', 'back keeps the API tab')
    })

    await step('L3 API settings: provider list, App ID, L4 model list, Escape goes back one level', async () => {
      await sheet.getByRole('button', { name: /API 设置/ }).click()
      assert.equal(await title(), 'API 设置')
      await sheet.getByRole('radio', { name: '火山引擎 · 豆包语音' }).click()
      await sheet.getByPlaceholder('仅旧版控制台需要').waitFor()
      await audit('L3-cloud-doubao')
      await sheet.getByRole('radio', { name: 'MiniMax 国内站' }).click()
      await sheet.getByRole('button', { name: /模型/ }).click()
      assert.equal(await title(), '模型')
      await audit('L4-cloud-model')
      await sheet.getByRole('radio', { name: 'speech-2.6-hd' }).click()
      assert.equal(await title(), 'API 设置', 'choosing a model returns to API settings')
      assert.equal((await settings()).minimaxModel, 'speech-2.6-hd')
      await sheet.getByPlaceholder('粘贴 API Key').fill('qa-key-123')
      await audit('L3-cloud-key')
      await p.keyboard.press('Escape')
      assert.equal(await title(), '音色', 'Escape goes back one level')
      await sheet.getByText('已填 Key', { exact: false }).waitFor()
    })

    await step('L3 API settings: 阿里云百炼 has its own key and region, its own voices, and previews with them', async () => {
      await sheet.getByRole('button', { name: /API 设置/ }).click()
      await sheet.getByRole('radio', { name: '阿里云百炼 · 新加坡（国际）' }).click()
      const key = sheet.getByPlaceholder('粘贴 API Key')
      assert.equal(await key.inputValue(), '', 'each provider keeps its own key')
      assert.equal(await key.getAttribute('type'), 'password')
      assert.equal(await sheet.getByPlaceholder('仅旧版控制台需要').count(), 0, 'no App ID field')
      assert.equal(await sheet.getByRole('button', { name: /模型/ }).count(), 0, 'one model only, nothing to choose')
      await sheet.getByText('一个汉字算 2 个字符', { exact: false }).waitFor()
      await audit('L3-cloud-bailian')
      await key.fill('qa-bailian-key')
      await p.keyboard.press('Escape')
      assert.equal(await title(), '音色')
      await sheet.getByText('阿里云百炼 · 新加坡（国际） · 已填 Key').waitFor()
      await capCheck('API 阿里云百炼')
      await sheet.getByRole('button', { name: '试听苏瑶 · 温柔', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'cloud_tts_synthesize' && c.args.request.provider === 'bailian'))
      const req = (await native()).calls.find(c => c.cmd === 'cloud_tts_synthesize' && c.args.request.provider === 'bailian').args.request
      assert.deepEqual([req.region, req.voice, req.model, req.apiKey], ['intl', 'Serena', 'qwen3-tts-flash', 'qa-bailian-key'])
      // 后面的步骤取第一条 API 合成请求, 这里的试听不留在记录里
      await p.evaluate(() => { const calls = window.__native.calls; for (let i = calls.length - 1; i >= 0; i--) if (calls[i].cmd === 'cloud_tts_synthesize') calls.splice(i, 1) })
      await sheet.getByRole('radio', { name: /沧明子/ }).click()
      await p.waitForFunction(() => JSON.parse(localStorage.getItem('lightread-settings')).bailianVoice === 'Eldric Sage')
      const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')))
      assert.deepEqual(
        [saved.ttsEngine, saved.cloudTtsProvider, saved.bailianRegion, saved.bailianApiKey, saved.minimaxApiKey],
        ['cloud', 'bailian', 'intl', 'qa-bailian-key', 'qa-key-123'], 'saved on this device, MiniMax key untouched')
      await audit('L2-cloud-bailian')
      await sheet.getByRole('button', { name: /API 设置/ }).click()
      await sheet.getByRole('radio', { name: 'MiniMax 国内站' }).click()
      assert.equal(await key.inputValue(), 'qa-key-123', 'switching back shows the MiniMax key again')
      await p.keyboard.press('Escape')
      assert.equal(await title(), '音色')
    })

    await step('L2 API with a key: preview spends quota, custom voice ID page', async () => {
      await sheet.getByRole('button', { name: '试听温润男声', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'cloud_tts_synthesize'))
      const req = (await native()).calls.find(c => c.cmd === 'cloud_tts_synthesize').args.request
      assert.ok(JSON.stringify(req).includes('Chinese (Mandarin)_Gentleman'), 'preview asks for the tapped voice')
      await sheet.getByRole('radio', { name: /自定义音色 ID/ }).click()
      assert.equal(await title(), '自定义音色 ID')
      await audit('L3-cloud-custom')
      await sheet.getByPlaceholder('填写控制台里的音色 ID').fill('qa-cloned-voice')
      await sheet.getByRole('button', { name: '使用这个音色', exact: true }).click()
      assert.equal(await title(), '音色')
      const s = await settings()
      assert.deepEqual([s.ttsEngine, s.minimaxVoice], ['cloud', 'qa-cloned-voice'])
      await sheet.getByText('qa-cloned-voice').waitFor()
      await audit('L2-cloud-custom-selected')
      await closeSheet()
      assert.match(await p.locator('.listen-options button').filter({ hasText: '音色' }).innerText(), /qa-cloned-voice · API/)
    })

    await step('paper reader: listening bar opens the same sheet', async () => {
      await p.evaluate(() => { const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings'); s.ttsEngine = 'edge' })
      await p.goto(base + '/#/library')
      await p.evaluate(() => { delete window.__TAURI_INTERNALS__ })
      await p.setInputFiles('input[type=file][multiple]', { name: 'listen-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(PDF) })
      await p.locator('.book-card').filter({ hasText: 'listen-test' }).click()
      await p.waitForURL(/paper|pdf/i).catch(() => {})
      await p.waitForTimeout(1500)
      await p.evaluate(installNative)
      const listen = p.getByRole('button', { name: /^听书$/ })
      if (!(await listen.first().isVisible())) await p.mouse.click(width / 2, 400)
      await listen.first().click()
      await p.locator('.tts-voice-row').click()
      await sheet.getByRole('tablist').waitFor()
      await audit('L2-paper-sheet')
      await sheet.getByRole('radio', { name: /云健/ }).click()
      await closeSheet()
      assert.match(await p.locator('.tts-voice-row').innerText(), /云健 · 在线/)
      await shot('L1-paper-row')
    })

    if (errors.length) failures.push(`[${tag}] page errors: ${[...new Set(errors)].join(' | ')}`)
    await browser.close()
  }
}

if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log(`\nall voice picker checks passed; screenshots in ${out}`)
