// API 语音端到端 (桌面界面): 听书面板配置 MiniMax / 豆包 / 阿里云百炼, 试听与朗读走原生命令 (模拟 IPC), 错误有明确提示.
// 需先起 vite dev: E2E_BASE=http://127.0.0.1:<端口> node scripts/e2e-cloud-tts.mjs
// App 的 API 语音在音色面板里 (分页, 不是这里的按钮), 由 scripts/e2e-voice-picker.mjs 的 L2 / L3 API 各步覆盖
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.E2E_BASE ?? 'http://localhost:5173'
const mobile = process.env.E2E_MOBILE === '1'
if (mobile) {
  console.log('App 的 API 语音由 scripts/e2e-voice-picker.mjs 覆盖 (音色面板的 L2 / L3 API 各步), 这里只测桌面界面')
  process.exit(0)
}
const shot = process.env.E2E_SHOT
const browser = await chromium.launch()
const page = await browser.newPage(mobile
  ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
  : { viewport: { width: 1280, height: 860 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))

const para = '夜色像一块浸了水的墨布，慢慢盖住了远处的山。'.repeat(8)
try {
  await page.goto(`${base}/#/library`)
  await page.setInputFiles('input[type=file][multiple]', {
    name: '语音测试.txt', mimeType: 'text/plain', buffer: Buffer.from(`第一章\n\n${para}\n\n${para}`),
  })
  await page.locator('.book-card').first().waitFor()
  await page.locator('.book-card').first().click()
  await page.waitForTimeout(2500)

  // 书已用网页存储打开; 从这里起应用认为自己在原生壳里
  await page.evaluate(async () => {
    const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js')
    const rate = 8000
    const pcm = new Int16Array(rate / 2).map((_, i) => Math.round(Math.sin(i / 3) * 8000))
    const head = new DataView(new ArrayBuffer(44))
    const tag = (at, text) => [...text].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)))
    tag(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); tag(8, 'WAVEfmt ')
    head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true)
    head.setUint32(24, rate, true); head.setUint32(28, rate * 2, true); head.setUint16(32, 2, true)
    head.setUint16(34, 16, true); tag(36, 'data'); head.setUint32(40, pcm.byteLength, true)
    const wav = await new Blob([head, pcm]).arrayBuffer()
    window.__cloudCalls = []
    window.__cloudError = ''
    mockWindows('main')
    mockIPC(async (cmd, args) => {
      if (cmd !== 'cloud_tts_synthesize') return null
      window.__cloudCalls.push(args.request)
      if (window.__cloudError) throw window.__cloudError
      return wav.slice(0)
    })
  })

  const calls = () => page.evaluate(() => window.__cloudCalls)
  const waitCalls = n => page.waitForFunction(count => window.__cloudCalls.length >= count, n, { timeout: 10000 })

  const listen = page.getByRole('button', { name: '听书', exact: false }).first()
  await listen.click()
  if (mobile) await page.getByRole('button', { name: /音色|声音/ }).first().click().catch(() => {})
  await page.getByRole('button', { name: 'API', exact: true }).click()
  const config = page.locator('.cloud-tts')
  await config.waitFor()

  const audition = config.getByRole('button', { name: '试听' })
  await audition.click()
  await page.getByText('还没有填写 API Key').first().waitFor()
  await page.locator('.toast').waitFor({ state: 'detached' })
  assert.equal((await calls()).length, 0, '没填 Key 时不发请求, 只提示')

  const key = config.locator('input[type=password]')
  await key.fill('  mm-test-key  ')
  await audition.click()
  await waitCalls(1)
  const first = (await calls())[0]
  assert.equal(first.provider, 'minimax')
  assert.equal(first.apiKey, 'mm-test-key')
  assert.equal(first.voice, 'female-chengshu')
  assert.equal(first.model, 'speech-2.8-turbo')
  assert.equal(first.region, 'cn')

  // 阿里云百炼: 地域在「服务商」一项里选, Key 单独保存, 没有模型和 App ID 两栏
  await config.getByRole('button', { name: '服务商' }).click()
  await page.getByRole('dialog').getByText('阿里云百炼 · 新加坡（国际，实验）').click()
  assert.equal(await key.inputValue(), '', '百炼的 Key 单独保存')
  assert.equal(await key.getAttribute('type'), 'password')
  assert.equal(await config.locator('.cloud-field').count(), 3, '只有服务商、Key、音色三栏')
  await config.getByText('汉字算 2 个', { exact: false }).waitFor()
  await key.fill(' bl-test-key ')
  await config.getByRole('button', { name: '音色' }).click()
  await page.getByRole('dialog').getByText('苏瑶 · 温柔').click()
  const bailianFrom = (await calls()).length
  await audition.click()
  await waitCalls(bailianFrom + 1)
  const preview = (await calls())[bailianFrom]
  assert.deepEqual(
    [preview.provider, preview.region, preview.voice, preview.model, preview.apiKey],
    ['bailian', 'intl', 'Serena', 'qwen3-tts-flash', 'bl-test-key'])
  await page.waitForFunction(() => document.querySelector('.cloud-voice .btn')?.textContent.trim() === '试听', null, { timeout: 10000 })
  assert.equal(await page.locator('.toast').count(), 0, '试听的音频放完了, 没有报错')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('lightread-settings')))
  assert.deepEqual(
    [saved.cloudTtsProvider, saved.bailianRegion, saved.bailianVoice, saved.bailianApiKey, saved.minimaxApiKey],
    ['bailian', 'intl', 'Serena', 'bl-test-key', 'mm-test-key'], '百炼的设置写进了本机存储, 没动 MiniMax 的 Key')
  if (shot) await page.screenshot({ path: shot.replace(/(\.\w+)$/, '-bailian$1') })

  await config.getByRole('button', { name: '服务商' }).click()
  await page.getByRole('dialog').getByText('火山引擎 · 豆包语音').click()
  assert.equal(await key.inputValue(), '', '两家的 Key 分开保存')
  await key.fill('db-test-key')
  await config.getByRole('button', { name: '音色' }).click()
  await page.getByRole('dialog').getByText('自定义音色 ID').click()
  await config.getByRole('textbox', { name: '音色 ID' }).fill('zh_female_wanwanxiaohe_moon_bigtts')
  if (shot) await page.screenshot({ path: shot })

  assert.equal(await page.locator('.tts-hint:visible').count(), 0, 'API 语音不显示其他引擎的说明')
  const overflow = await config.evaluate(el => el.scrollWidth - el.clientWidth)
  assert.ok(overflow <= 1, `面板横向溢出 ${overflow}px`)

  const voiceSheet = async open => {
    if (!mobile) return
    if (open) await page.getByRole('button', { name: /音色/ }).first().click()
    else await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
  }
  await voiceSheet(false)
  const before = (await calls()).length
  await page.locator('.tts-play').first().click()
  await waitCalls(before + 1)
  const spoken = (await calls())[before]
  assert.equal(spoken.provider, 'doubao')
  assert.equal(spoken.apiKey, 'db-test-key')
  assert.equal(spoken.voice, 'zh_female_wanwanxiaohe_moon_bigtts')
  assert.equal(spoken.resourceId, 'seed-tts-1.0')
  assert.ok(spoken.text.length > 0)
  await page.waitForTimeout(500)
  assert.ok((await calls()).length - before <= 4 + 2, '预取不应超过上限太多 (按字计费)')

  // 朗读中换成百炼: 从当前位置用百炼重新合成 (配置签名变了), 用的是先前填好的 Key 与音色
  await voiceSheet(true)
  await config.getByRole('button', { name: '服务商' }).click()
  await page.getByRole('dialog').getByText('阿里云百炼 · 新加坡（国际，实验）').click()
  await page.waitForFunction(() => window.__cloudCalls.some(c => c.provider === 'bailian' && c.text.length > 20), null, { timeout: 15000 })
  const reread = (await calls()).findLast(c => c.provider === 'bailian')
  assert.deepEqual([reread.region, reread.voice, reread.apiKey], ['intl', 'Serena', 'bl-test-key'])

  // 换 Key 会重置失败状态; 鉴权失败给明确提示, 不只说音色不可用。百炼分地域 (北京 / 新加坡的 Key 不通用):
  // 提示同时说可能是地域选错了 (2026-12-12 回顾)
  await page.evaluate(() => { window.__cloudError = 'cloud_tts:auth:invalid key' })
  const failedFrom = (await calls()).length
  await key.fill('bl-bad-key')
  await key.press('Enter')
  await page.waitForFunction(from => window.__cloudCalls.slice(from).some(c => c.apiKey === 'bl-bad-key'), failedFrom, { timeout: 15000 })
  await page.getByText('Key 无效，或与所选地域不符', { exact: false }).first().waitFor({ timeout: 15000 })

  // The test server returns WAV bytes over mock IPC. No vendor account is needed.
  await page.evaluate(() => { window.__cloudError = '' })
  await config.getByRole('button', { name: '服务商' }).click()
  await page.getByRole('dialog').getByText('自定义 · OpenAI 兼容').click()
  const address = config.locator('input[type=url]')
  assert.equal(await key.inputValue(), '')
  await address.fill('https://one.test/v1')
  await key.fill('first-test-key')
  await address.fill('https://two.test/v1/audio/speech')
  await address.press('Enter')
  assert.equal(await key.inputValue(), '')
  await key.fill('second-test-key')
  const start = (await calls()).length
  await page.locator('.tts-play').first().click()
  await waitCalls(start + 1)
  const custom = (await calls())[start]
  assert.deepEqual([custom.provider, custom.endpoint, custom.apiKey, custom.voice],
    ['custom', 'https://two.test/v1/audio/speech', 'second-test-key', 'alloy'])
  assert.equal(await address.isDisabled(), true)
  assert.equal(await key.isDisabled(), true)
  assert.deepEqual(errors, [])
  console.log(`e2e-cloud-tts ok (${mobile ? 'mobile' : 'desktop'})`)
} finally {
  await browser.close()
}
