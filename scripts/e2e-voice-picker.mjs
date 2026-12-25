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

// 听书测试书第 1 段的第一句比句子块的四行还长 (2026-12-12 用户: 长句后半句被截掉看不到)
const longSentence = '苏格拉底在比雷埃夫斯港参加完祭神的节日，正要回城的时候被玻勒马霍斯拦住，于是在克法洛斯家里和格劳孔、阿德曼托斯以及色拉叙马霍斯一起讨论什么是正义，正义的人是否比不正义的人生活得更好。'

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
    model: { id: 'qwen3-tts-0.6b-q4', kind: 'tts', size: 708 * MB, installed: false, downloaded: 0, running: false, supported: true, reasons: [], crashed: false, speed: null, gpu: null },
  }
  const emit = (event, payload) => callbacks.get(handlers[event])?.({ event, id: 1, payload })
  // 1.5 秒的静音 WAV (24 kHz 单声道 16 位): 播放器解得出来, 句子才会往前走
  const silentWav = () => {
    const rate = 24000, n = rate * 3 / 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf)
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)) }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 40 < 20 ? 300 : -300, true)
    return buf
  }
  window.__TAURI_INTERNALS__ = {
    transformCallback(cb) { const i = ++id; callbacks.set(i, cb); return i },
    unregisterCallback(i) { callbacks.delete(i) },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    async invoke(cmd, args = {}) {
      const { onEvent: _ignored, ...rest } = args
      native.calls.push({ cmd, args: rest })
      const m = native.model
      switch (cmd) {
        case 'plugin:event|listen': handlers[args.event] = args.handler; return ++id
        case 'edge_tts_synthesize': case 'cloud_tts_synthesize': await wait(80); return silentWav()
        case 'local_llm_speak': await wait(400); return new ArrayBuffer(8)
        case 'local_llm_status': return { available: true, models: [{ ...m }] }
        case 'local_llm_speech_cache': if (args.clear) native.cacheBytes = 0; return native.cacheBytes ?? 52428800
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
      try { await fn(); console.log(`PASS [${tag}] ${name}`) } catch (e) {
        // 断言失败时带上实际值 / 期望值和出错的行, 不然只看得到「Expected values to be strictly equal」
        const detail = 'actual' in e ? ` (actual ${JSON.stringify(e.actual)}, expected ${JSON.stringify(e.expected)})` : ''
        const where = /e2e-voice-picker\.mjs:(\d+)/.exec(e.stack ?? '')?.[1]
        failures.push(`[${tag}] ${name}: ${e.message.split('\n')[0]}${detail}${where ? ` at line ${where}` : ''}`); console.log(`FAIL [${tag}] ${name}`); await shot(`fail-${name.replace(/\W+/g, '-')}`).catch(() => {}) }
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
      const para = Array.from({ length: 10 }, (_, i) => `第${i + 1}段，${i === 0 ? longSentence : '苏格拉底与格劳孔讨论正义与城邦。'}这是用来听书的长句子。`).join('\n\n')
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

    // 2026-12-12 用户: 听书面板里正在读的句子要更友好地显示 —— 紧接书名、大字, 前后句淡显, 封面让位
    await step('L1 listening panel: the sentence being read stands out, with its neighbours dimmed', async () => {
      // 导入时的提示还在面板里时, 它消失会让下面整体上移; 等它走了再量播放键位置
      await p.getByText('已添加 1 本书').waitFor({ state: 'detached', timeout: 15000 })
      await p.locator('.tts-panel').getByRole('button', { name: '开始听书' }).click()
      const current = p.locator('.listen-now-current')
      await p.waitForFunction(() => /第\d+段/.test(document.querySelector('.listen-now-current')?.textContent ?? '') && document.querySelectorAll('.listen-now-side').length > 0, null, { timeout: 15000 })
      assert.equal(await p.locator('.listen-hero.compact').count(), 1, 'the cover shrinks while listening')
      const look = await p.evaluate(() => {
        const cur = getComputedStyle(document.querySelector('.listen-now-current'))
        const side = getComputedStyle(document.querySelector('.listen-now-side'))
        const hero = document.querySelector('.listen-hero').getBoundingClientRect()
        const now = document.querySelector('.listen-now').getBoundingClientRect()
        const options = document.querySelector('.listen-options').getBoundingClientRect()
        return { cur: parseFloat(cur.fontSize), side: parseFloat(side.fontSize), border: cur.borderLeftWidth, sideColor: side.color, curColor: cur.color, below: now.top >= hero.bottom - 1 && now.bottom <= options.top + 1 }
      })
      assert.ok(look.cur > look.side, `current ${look.cur}px vs neighbours ${look.side}px`)
      assert.notEqual(look.sideColor, look.curColor, 'neighbours are dimmed')
      assert.equal(look.border, '3px')
      assert.ok(look.below, 'the sentence sits right under the title, above the options')
      assert.ok((await current.innerText()).length > 0)
      // 播放键不随句子长短上下跳 (2026-12-12 手机上: 一分钟里在 547–764px 之间移动)
      const tops = await p.evaluate(async () => {
        const seen = new Map()
        for (const until = Date.now() + 8000; Date.now() < until && seen.size < 4;) {
          const text = document.querySelector('.listen-now-current')?.textContent ?? ''
          if (text && !seen.has(text)) {
            // 句子块固定高度后不能被面板压扁: 前后句、当前句都要整行落在块里 (手机上曾被压到 113px, 前后句拦腰截断)
            // 放不下时收起的前后句不算; 当前句要整句落在句子块里, 不能截掉后半句
            const box = document.querySelector('.listen-now').getBoundingClientRect()
            const cut = [...document.querySelectorAll('.listen-now-side, .listen-now-current')].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect()).some(r => r.top < box.top - 1 || r.bottom > box.bottom + 1)
            const cur = document.querySelector('.listen-now-current')
            const whole = cur.scrollHeight <= cur.clientHeight + 1 && cur.getBoundingClientRect().bottom <= box.bottom + 1
            seen.set(text, [Math.round(document.querySelector('.tts-play').getBoundingClientRect().top), cut, whole])
          }
          await new Promise(r => setTimeout(r, 50))
        }
        return [...seen]
      })
      assert.ok(new Set(tops.map(([text]) => text.length)).size >= 2, `sentences of different lengths: ${JSON.stringify(tops)}`)
      const ys = tops.map(([, [top]]) => top)
      assert.ok(Math.max(...ys) - Math.min(...ys) <= 1, `the play button stays put: ${JSON.stringify(tops)}`)
      assert.ok(tops.every(([, [, cut]]) => !cut), `no line of the sentence block is cut off: ${JSON.stringify(tops)}`)
      assert.ok(tops.some(([text]) => text.includes(longSentence)), `the long sentence was read: ${JSON.stringify(tops)}`)
      assert.ok(tops.every(([, [, , whole]]) => whole), `every sentence is shown whole: ${JSON.stringify(tops)}`)
      // 矮一些的手机上面板内容比屏幕高: 句子块保持原来的高度 (面板改为滚动), 不能被弹性布局压扁 (手机上曾被压到 113px, 前后句拦腰截断)
      const blockHeight = () => p.evaluate(() => Math.round(document.querySelector('.listen-now').getBoundingClientRect().height))
      const tall = await blockHeight()
      await p.setViewportSize({ width, height: 667 })
      await p.waitForTimeout(100)
      const short = await blockHeight()
      await p.setViewportSize({ width, height: 800 })
      assert.ok(Math.abs(short - tall) <= 1, `the sentence block keeps its height on a 667px screen: ${tall}px -> ${short}px`)
      await shot('L1-playing')
      await p.locator('.tts-panel').getByRole('button', { name: '停止' }).click()
      await p.locator('.listen-now-label').waitFor()
      // 2026-12-12 手机上: 停止后大封面、上次听到的句子、提前缓存把播放键挤出首屏 (要往下滑才看得到), 底部还重复一块「上次听到」
      await p.setViewportSize({ width, height: 667 })
      // 导入书时的「已添加 1 本书」会显示在面板里, 关掉再量
      while (await p.locator('.toast .message-close').count()) await p.locator('.toast .message-close').first().click()
      await p.waitForFunction(() => !document.querySelector('.toast'))
      const stopped = await p.evaluate(() => {
        const panel = document.querySelector('.tts-panel')
        panel.scrollTop = 0
        const quote = panel.querySelector('.listen-now-current')?.textContent.trim().slice(0, 8) ?? ''
        const shown = [...panel.querySelectorAll('*')].filter(n => !n.children.length && quote && n.textContent.includes(quote)).length
        return { playBottom: panel.querySelector('.tts-play').getBoundingClientRect().bottom, vh: innerHeight, shown, compact: !!panel.querySelector('.listen-hero.compact') }
      })
      await shot('L1-stopped-667')
      await p.setViewportSize({ width, height: 800 })
      assert.ok(stopped.playBottom <= stopped.vh, `play button ends at ${stopped.playBottom}px, screen is ${stopped.vh}px`)
      assert.equal(stopped.shown, 1, '上次听到的那句只出现一次')
      assert.ok(stopped.compact, 'the cover stays small while there is a last-listened sentence')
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

    // 离线只有本机语音 QwenTTS (Kokoro 已去掉, 2026-12-11): 没有「标准 / QwenTTS」切换, 没有语音包
    await step('L2 offline: experimental label, download, voices by gender, preview, fallback and crash', async () => {
      await tab('离线').click()
      assert.equal(await sheet.getByRole('tab', { name: 'QwenTTS' }).count(), 0, 'QwenTTS has no tab of its own')
      assert.equal(await sheet.locator('.vp-seg').count(), 0, 'no engine switch inside offline')
      assert.equal(await sheet.getByRole('button', { name: /下载离线语音包/ }).count(), 0, 'no Kokoro pack')
      await sheet.getByText('实验性功能', { exact: false }).first().waitFor()
      await audit('L2-offline-download')
      await sheet.getByRole('button', { name: /^下载离线语音（/ }).click()
      await sheet.getByRole('radio', { name: /Uncle Fu/ }).waitFor()
      assert.equal((await settings()).ttsEngine, 'qwen', 'finished download switches to offline')
      assert.ok(await tab('离线').locator('.vp-tab-dot').count(), 'the dot sits on offline while it is in use')
      assert.equal(await tab('在线').locator('.vp-tab-dot').count(), 0)
      for (const g of ['女声', '男声']) await sheet.getByRole('heading', { name: g, exact: true }).waitFor()
      // 2026-12-12 用户: 每种性别先列 3 个, 点「更多音色」看其余
      assert.equal(await sheet.locator('ul.vp-list').nth(0).getByRole('radio').count(), 3)
      assert.equal(await sheet.getByRole('radio', { name: /德语女声/ }).count(), 0, 'community voices beyond the first three stay folded')
      await sheet.getByRole('button', { name: /更多音色/ }).first().click()
      await sheet.getByRole('radio', { name: /德语女声/ }).waitFor()
      await sheet.getByRole('button', { name: '收起', exact: true }).first().click()
      assert.equal(await sheet.getByRole('radio', { name: /德语女声/ }).count(), 0)
      // 2026-12-12 用户: 提前缓存的时长自己定, 最多 1 小时; 2026-12-25 默认改为 5 分钟
      const cache = sheet.getByRole('group', { name: '提前缓存' })
      assert.equal(await cache.getByRole('button', { name: '5 分钟', exact: true }).getAttribute('aria-pressed'), 'true')
      await cache.getByRole('button', { name: '1 小时', exact: true }).click()
      assert.equal((await settings()).offlineCacheMinutes, 60)
      // 预设之外手动输入: 就地展开输入框, 保存后按钮显示所填时长; 超出范围的按 1–180 分钟收紧
      await cache.getByRole('button', { name: '自定义', exact: true }).click()
      const custom = sheet.getByRole('spinbutton', { name: '提前缓存多久' })
      await custom.fill('45')
      await sheet.getByRole('button', { name: '保存', exact: true }).click()
      assert.equal((await settings()).offlineCacheMinutes, 45)
      assert.equal(await cache.getByRole('button', { name: '45 分钟', exact: true }).getAttribute('aria-pressed'), 'true')
      await cache.getByRole('button', { name: '45 分钟', exact: true }).click()
      await sheet.getByRole('spinbutton', { name: '提前缓存多久' }).fill('999')
      await sheet.getByRole('button', { name: '保存', exact: true }).click()
      assert.equal((await settings()).offlineCacheMinutes, 180)
      await cache.getByRole('button', { name: '30 分钟', exact: true }).click()
      // 2026-12-12 用户: 缓存支持清理 —— 显示占用, 一键清除
      await sheet.getByText('缓存占用 50 MB', { exact: true }).waitFor()
      await sheet.getByRole('button', { name: '清除缓存', exact: true }).click()
      await sheet.getByText('还没有缓存', { exact: true }).waitFor()
      assert.ok((await native()).calls.some(c => c.cmd === 'local_llm_speech_cache' && c.args.clear === true))
      await sheet.getByRole('radio', { name: /Uncle Fu/ }).click()
      assert.equal((await settings()).qwenVoice, 'uncle_fu')
      // 试听要等几秒: 等待时有说明, 再点一次取消
      await sheet.getByRole('button', { name: '试听Uncle Fu', exact: true }).click()
      await sheet.getByText('正在准备试听', { exact: false }).waitFor()
      await sheet.getByRole('button', { name: '停止试听', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'local_llm_cancel' && c.args.speech))
      assert.equal(await sheet.getByText('正在准备试听', { exact: false }).count(), 0)
      await sheet.getByRole('button', { name: '试听Uncle Fu', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.filter(c => c.cmd === 'local_llm_speak' && c.args.voice === 'uncle_fu').length === 2)
      await audit('L2-offline-ready')
      // 目录里没有的 id (别的设备同步来的): 按默认音色读, 面板里选中的也是它
      await p.evaluate(() => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').qwenVoice = 'gone' })
      await p.waitForFunction(() => document.querySelector('.vp-pick[aria-checked=true] .vp-name')?.textContent.includes('普通话女声'))
      await sheet.getByRole('radio', { name: /Uncle Fu/ }).click()
      await closeSheet()
      assert.match(await p.locator('.listen-options button').filter({ hasText: '音色' }).innerText(), /Uncle Fu · 离线/)
      await p.evaluate(() => { window.__native.model.crashed = true })
      await openSheet()
      await sheet.getByText('上次用离线语音时轻阅意外退出', { exact: false }).waitFor()
      assert.equal(await sheet.getByText('离线语音还没准备好，先用在线语音朗读。').count(), 0, 'crash note already says it, no second note')
      await audit('L2-offline-crashed')
      await sheet.getByRole('button', { name: '再试一次', exact: true }).click()
      await p.waitForFunction(() => window.__native.calls.some(c => c.cmd === 'local_llm_clear_crash'))
      await closeSheet()
      // 带不动、也没下载过: 离线页只有一句说明
      await p.evaluate(() => { Object.assign(window.__native.model, { installed: false, downloaded: 0, supported: false, reasons: ['内存不足 6 GB'] }) })
      await openSheet()
      await tab('离线').click()
      await sheet.getByText('这台设备用不了离线语音', { exact: false }).waitFor()
      assert.equal(await sheet.getByRole('tabpanel').getByRole('button').count(), 0, 'nothing to tap on an unsupported device')
      await audit('L2-offline-unsupported')
      await closeSheet()
      await p.evaluate(() => { Object.assign(window.__native.model, { supported: true, reasons: [] }) })
      await openSheet()
      await p.waitForFunction(() => document.querySelector('.vp-tab.active')?.textContent.trim() === '离线')
      await sheet.getByText('离线语音还没准备好，先用在线语音朗读。').waitFor()
      assert.match(await p.locator('.listen-options button').filter({ hasText: '音色' }).innerText(), /· 在线/, 'summary tells the truth while falling back')
      await audit('L2-offline-fallback')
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
      await sheet.getByRole('radio', { name: '阿里云百炼 · 新加坡（国际，实验）' }).click()
      const key = sheet.getByPlaceholder('粘贴 API Key')
      assert.equal(await key.inputValue(), '', 'each provider keeps its own key')
      assert.equal(await key.getAttribute('type'), 'password')
      assert.equal(await sheet.getByPlaceholder('仅旧版控制台需要').count(), 0, 'no App ID field')
      assert.equal(await sheet.getByRole('button', { name: /模型/ }).count(), 0, 'one model only, nothing to choose')
      await sheet.getByText('汉字算 2 个', { exact: false }).waitFor()
      await audit('L3-cloud-bailian')
      await key.fill('qa-bailian-key')
      await p.keyboard.press('Escape')
      assert.equal(await title(), '音色')
      await sheet.getByText('阿里云百炼 · 新加坡（国际，实验） · 已填 Key').waitFor()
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
