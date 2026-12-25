// The provider boundary is a fixture. Exercise actual chat and Dianjing request and response paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      export { chatCompletionsUrl, chatStream, readChatStream, chooseAiService, aiState } from './src/services/ai'
      export { streamDianjing } from './src/services/dianjing/client'
    `,
    resolveDir: process.cwd(),
  },
  plugins: [{
    name: 'mock-provider',
    setup(builder) {
      const replacements = {
        net: 'export const fetchRemote = (url, _, opts) => globalThis.__qaAI.fetch(url, opts)',
        settings: 'export const useSettings = () => globalThis.__qaAI.settings',
        i18n: 'export const t = key => key',
        localLlm: 'export const localChat = null, localChatStatus = null, LOCAL_CHAT_NOT_READY = "not ready"',
        vue: 'export const reactive = value => value',
      }
      builder.onResolve({ filter: /(^|\/)(net|settings|localLlm|i18n|vue)(\.ts)?$/ }, ({ path }) =>
        ({ path: path.split('/').at(-1).replace(/\.ts$/, ''), namespace: 'mock' }))
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: replacements[path] }))
    },
  }],
  format: 'esm', bundle: true, write: false, platform: 'node',
})
const { chatCompletionsUrl, readChatStream, chatStream, streamDianjing, chooseAiService, aiState } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const own = { kind: 'own', baseUrl: 'https://example.test/proxy/v1/chat/completions/?rev=2', apiKey: 'test-only', model: ' test-model ' }
const req = { mode: 'mark', lang: 'zh', book: {}, text: '[1.1] 这是测试。' }
function provider(reply) {
  const calls = []
  globalThis.__qaAI = {
    settings: { aiProvider: 'custom', aiModel: own.model, aiBaseUrl: own.baseUrl, aiApiKey: own.apiKey },
    fetch: (url, options) => {
      calls.push({ url, headers: options.headers, body: JSON.parse(options.body) })
      return reply()
    },
  }
  return calls
}

test('20562e28 代理查询参数保留在末尾，完整接口不重复拼接', () => {
  assert.equal(chatCompletionsUrl(own.baseUrl), 'https://example.test/proxy/v1/chat/completions?rev=2')
  assert.equal(chatCompletionsUrl(' https://example.test/v1/?rev=2 '), 'https://example.test/v1/chat/completions?rev=2')
})

test('20562e28 同一自定义配置在助手与点睛均可读取整段 JSON 或无末尾换行的 SSE', async () => {
  const message = '{"t":"key","s":"1.1","r":3}'
  const json = JSON.stringify({ choices: [{ message: { content: message } }] })
  for (const text of [json, 'data: ' + json, 'data: ' + JSON.stringify({ choices: [{ delta: { content: message } }] })]) {
    const calls = provider(() => new Response(text, { headers: { 'content-type': 'text/plain' } }))
    assert.deepEqual(await Array.fromAsync(chatStream([{ role: 'user', content: '短问题' }])), [message])
    const items = []
    const result = await streamDianjing(req, own, item => items.push(item))
    assert.deepEqual(items, [JSON.parse(message)])
    assert.equal(result.good, 1)
    assert.equal(calls.length, 2)
    for (const { url, headers, body } of calls) {
      assert.equal(url, 'https://example.test/proxy/v1/chat/completions?rev=2')
      assert.equal(headers.authorization, 'Bearer test-only')
      assert.equal(body.model, 'test-model')
    }
  }
})

test('20562e28 空响应和错误对象不得误报连接成功，第三方 429 不消耗内置额度', async () => {
  for (const text of ['data: [DONE]\n', '{"choices":[]}', '{"error":{"message":"bad model"}}', '<html>login</html>']) {
    await assert.rejects(Array.fromAsync(readChatStream(new Response(text))))
  }
  provider(() => new Response('rate exceeded', { status: 429 }))
  await assert.rejects(streamDianjing(req, own, () => {}), { code: 'providerRate' })
  await assert.rejects(streamDianjing(req, { kind: 'builtin', baseUrl: 'https://example.test/v1' }, () => {}), { code: 'quota' })
})

test('20562e28 使用新模型参数时助手和点睛都不发送被拒绝的温度参数', async () => {
  const calls = provider(() => Response.json({ choices: [{ message: { content: '{"t":"meta","fiction":false}' } }] }))
  const model = 'gpt-6.3-astra'
  globalThis.__qaAI.settings.aiModel = model
  await Array.fromAsync(chatStream([{ role: 'user', content: '测试' }], undefined, { maxTokens: 120 }))
  await streamDianjing(req, { ...own, model }, () => {})
  assert.deepEqual(calls.map(c => c.body.max_completion_tokens), [120, 1500])
  for (const { body } of calls) {
    assert.ok(!('temperature' in body))
    assert.ok(!('max_tokens' in body))
  }
})

test('20562e28 切到自定义时未填参数不能借用试用通道通过测试', () => {
  provider(() => { throw new Error('must not request') })
  chooseAiService('trial')
  chooseAiService('custom')
  assert.equal(aiState().kind, 'setup')
  assert.equal(globalThis.__qaAI.settings.aiBaseUrl, '')
})

// 2026-12-21 f74a8e6e 和 2026-12-10 54e8de31：解读请求及新对话的提示词边界。
test('f74a8e6e 解读替换双花括号并显示实际提问，未自定义时仍保留原来的引用', async () => {
  const { explainQuestion } = await import('../src/services/explainPrompt.ts')
  const custom = explainQuestion('开篇', 'zh', '简短解释 {{text}}', '解读这段文字')
  assert.deepEqual(custom, { content: '简短解释 开篇' })
  const original = explainQuestion('开篇', 'zh', '', '解读这段文字')
  assert.equal(original.label, '解读这段文字')
  assert.equal(original.quote, '开篇')
  assert.match(original.content, /开篇/)
})

test('54e8de31 个人初始提示词和阅读上下文同时保留，清空后恢复默认，不改变点睛协议', async () => {
  const { withInitialPrompt } = await import('../src/services/explainPrompt.ts')
  const base = '正在阅读测试书'
  assert.equal(withInitialPrompt(base, '   '), base)
  assert.equal(withInitialPrompt(base, '  先说结论  '), base + '\n\n先说结论')
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { SETTING_CLASSES } = await import('../src/services/sync/settingsSync.ts')
  assert.equal(settingsDefaults().aiInitialPrompt, '')
  assert.equal(SETTING_CLASSES.aiInitialPrompt, 'sync')
  const calls = provider(() => Response.json({ choices: [{ message: { content: '{"t":"meta","fiction":false}' } }] }))
  globalThis.__qaAI.settings.aiInitialPrompt = 'LR_QA_INITIAL'
  await streamDianjing(req, own, () => {})
  assert.ok(!JSON.stringify(calls[0].body.messages).includes('LR_QA_INITIAL'))
})

test('接口在正文里报错时转述原因，地址缺协议时说明怎么填', async () => {
  for (const error of [{ message: '余额不足' }, '余额不足']) {
    provider(() => new Response(JSON.stringify({ error }), { headers: { 'content-type': 'application/json' } }))
    await assert.rejects(Array.fromAsync(chatStream([{ role: 'user', content: '问' }])), { message: '余额不足' })
  }
  assert.throws(() => chatCompletionsUrl('api.example.test/v1'), { message: 'ai.badUrl' })
})
