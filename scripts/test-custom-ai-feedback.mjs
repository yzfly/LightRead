// The provider boundary is a fixture. Exercise actual chat and Dianjing request and response paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      export { chatCompletionsUrl, chatStream, readChatStream, chooseAiService, aiState } from './src/services/ai'
      export { streamDianjing } from './src/services/dianjing/client'
      export { agentStream } from './src/mobile/services/readingAgent'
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
        storage: 'export const getStorage = () => globalThis.__qaAI.storage',
        agentBook: 'export const readPassages = () => { throw Error("unexpected book access") }',
        baseline: 'export const createDexieSyncStore = () => { throw Error("unexpected sync") }',
      }
      builder.onResolve({ filter: /(^|\/)(net|settings|localLlm|i18n|vue|storage|agentBook|baseline)(\.ts)?$/ }, ({ path }) =>
        ({ path: path.split('/').at(-1).replace(/\.ts$/, ''), namespace: 'mock' }))
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: replacements[path] }))
    },
  }],
  format: 'esm', bundle: true, write: false, platform: 'node',
})
const { chatCompletionsUrl, readChatStream, chatStream, streamDianjing, chooseAiService, aiState, agentStream } =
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

// 2026-12-29 feedback 76b2d3de. A blank follow-up plan used to discard retrieved notes.
test('76b2d3de library assistant uses retrieved notes after an empty follow-up plan', async () => {
  const question = [{ role: 'system', content: 'Test library' }, { role: 'user', content: 'Review annotations' }]
  const message = content => Response.json({ choices: [{ message: { content } }] })
  const plan = () => message('{"calls":[{"tool":"notes"}]}')
  const empty = () => new Response('data: {"choices":[{"delta":{"reasoning_content":"internal"},"finish_reason":"length"}]}\n\ndata: [DONE]\n')
  const run = (...responses) => {
    const calls = provider(() => responses.shift()())
    globalThis.__qaAI.storage = {
      listBooks: () => [{ id: 'a', title: 'Almanac' }, { id: 'b', title: 'Hidden', noSync: true }],
      listAnnotations: id => [{ text: 'Orion', note: 'winter-' + id, createdAt: 1700000000000 }],
    }
    const steps = []
    const stream = agentStream({ privateBooks: false, local: false, onStep: step => steps.push(step), onEvidence() {} })
    return { calls, steps, result: Array.fromAsync(stream(question)) }
  }
  for (const blank of [empty, () => message('  ')]) {
    const { result, calls, steps } = run(plan, blank, () => message('Winter skies [1]'))
    assert.deepEqual(await result, ['Winter skies [1]'])
    assert.deepEqual(steps, ['plan', 'notes', 'plan', 'answer'])
    assert.equal(calls.length, 3)
    assert.match(calls[2].body.messages.at(-1).content, /winter-a/)
    assert.doesNotMatch(JSON.stringify(calls), /winter-b|Hidden|internal/)
  }
  // A first plan that was all reasoning is asked for once more, without the length limit
  const roomy = run(empty, plan, () => message('{"calls":[]}'), () => message('Winter skies [1]'))
  assert.deepEqual(await roomy.result, ['Winter skies [1]'])
  assert.deepEqual(roomy.calls.map(call => call.body.max_tokens), [400, undefined, undefined, undefined])
  await assert.rejects(run(empty, empty).result, { name: 'EmptyReplyError' })
  await assert.rejects(run(() => message(' ')).result, { name: 'EmptyReplyError' })
  await assert.rejects(run(plan, () => new Response('busy', { status: 429 })).result, /429/)
  await assert.rejects(run(plan, () => message('{"calls":[]}'), empty).result, { name: 'EmptyReplyError' })
})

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
  Object.assign(globalThis.__qaAI.settings, { aiBaseUrl: '', aiModel: '', aiApiKey: '' })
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

// 2026-12-25 ccd828a1：自定义服务填好后换到别家再换回来，要重新填一遍。
test('ccd828a1 各家 AI 服务的地址、名称和 Key 分开记，换回来原样填上，Key 不带给别家', () => {
  provider(() => { throw new Error('must not request') })
  const s = globalThis.__qaAI.settings
  const mine = { aiBaseUrl: own.baseUrl, aiModel: own.model, aiApiKey: own.apiKey }
  const now = () => ({ aiBaseUrl: s.aiBaseUrl, aiModel: s.aiModel, aiApiKey: s.aiApiKey })
  chooseAiService('deepseek')
  assert.equal(s.aiBaseUrl, 'https://api.deepseek.com')
  assert.equal(s.aiApiKey, '')
  s.aiApiKey = 'deepseek-only'
  chooseAiService('custom')
  assert.deepEqual(now(), mine)
  chooseAiService('trial')
  chooseAiService('custom')
  assert.deepEqual(now(), mine)
  chooseAiService('local')
  chooseAiService('custom')
  assert.deepEqual(now(), mine)
  chooseAiService('deepseek')
  assert.equal(s.aiApiKey, 'deepseek-only')
})

test('ccd828a1 升级前停在内置 AI 时留下的 Key 交给接着选的那家，不丢', () => {
  provider(() => { throw new Error('must not request') })
  const s = globalThis.__qaAI.settings
  Object.assign(s, { aiProvider: 'trial', aiBaseUrl: 'https://lightread-ai.jiangshu.ai/v1', aiModel: 'm', aiApiKey: 'old-key' })
  chooseAiService('siliconflow')
  assert.equal(s.aiApiKey, 'old-key')
  assert.equal(s.aiBaseUrl, 'https://api.siliconflow.cn/v1')
})

test('ccd828a1 记下的各家设置含 Key，只在同步密钥时带走', async () => {
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { SETTING_CLASSES } = await import('../src/services/sync/settingsSync.ts')
  assert.deepEqual(settingsDefaults().aiProfiles, {})
  assert.equal(SETTING_CLASSES.aiProfiles, 'secret')
})

// 2026-12-25 c76afcb3：有的自定义服务对话正常，点睛却失败。
const marks = ['{"t":"key","s":"1.1","r":3,"why":"定义 {重要}"}', '{"t":"gist","p":1,"text":"段意"}']
const parsed = marks.map(m => JSON.parse(m))
const reply = (content, finish = 'stop') => Response.json({ choices: [{ message: { content }, finish_reason: finish }] })
test('c76afcb3 模型改写成数组、多行 JSON、外包一层或带思考段时照样认出标记', async () => {
  const shapes = {
    一行数组: `[${marks}]`,
    多行对象: parsed.map(m => JSON.stringify(m, null, 2)).join('\n'),
    多行数组: JSON.stringify(parsed, null, 2),
    外包一层: JSON.stringify({ items: parsed }),
    外包一层多行: JSON.stringify({ items: parsed }, null, 2),
    思考段: `<think>\n先看 {第一句}\n再看第二句\n</think>\n${marks.join('\n')}`,
  }
  for (const [name, content] of Object.entries(shapes)) {
    provider(() => reply(content))
    const items = []
    const result = await streamDianjing(req, { ...own, model: name }, item => items.push(item))
    assert.deepEqual(items, parsed, name)
    assert.equal(result.bad, 0, name)
  }
})

test('c76afcb3 写断的一行只丢它自己，后面的标记照常', async () => {
  provider(() => reply(`{"t":"key","s":\n${marks.join('\n')}\n{"t":"key"`))
  const items = []
  const result = await streamDianjing(req, own, item => items.push(item))
  assert.deepEqual(items, parsed)
  assert.equal(result.bad, 2)
})

test('c76afcb3 思考用完输出上限时放宽再试一次，之后直接用放宽的上限；仍不够则说明原因', async () => {
  const calls = provider(() => (calls.at(-1).body.max_tokens > 1500 ? reply(marks.join('\n')) : reply('', 'length')))
  const channel = { ...own, model: 'reasoner' }
  const items = []
  await streamDianjing(req, channel, item => items.push(item))
  assert.deepEqual(items, parsed)
  await streamDianjing(req, channel, () => {})
  assert.deepEqual(calls.map(c => c.body.max_tokens), [1500, 8000, 8000])
  provider(() => reply('', 'length'))
  await assert.rejects(streamDianjing(req, { ...own, model: 'endless' }, () => {}), { code: 'thinking' })
  // 平常的空回答不是长度问题，不多花一次请求
  const once = provider(() => reply(''))
  await assert.rejects(streamDianjing(req, { ...own, model: 'silent' }, () => {}), { code: 'format' })
  assert.equal(once.length, 1)
})

// 2026-12-26 智能点睛在推理模型耗尽输出额度后，没有办法从应用里关闭思考。
test('点睛关闭思考只作用于自己的点睛请求，按服务选择参数，普通对话不受影响', async () => {
  for (const [model, baseUrl, expected] of [
    ['deepseek-v4-flash', own.baseUrl, { thinking: { type: 'disabled' } }],
    ['Qwen/Qwen3.5-Plus', own.baseUrl, { enable_thinking: false }],
    ['deepseek-ai/DeepSeek-V4-Flash', 'https://api.siliconflow.cn/v1', { enable_thinking: false }],
    ['gpt-5.2', own.baseUrl, { reasoning_effort: 'none' }],
  ]) {
    const calls = provider(() => reply(marks.join('\n')))
    await streamDianjing(req, { ...own, model, baseUrl, disableThinking: true }, () => {})
    assert.equal(calls.length, 1)
    const params = b => Object.fromEntries(Object.entries(b).filter(([k]) => ['thinking','enable_thinking','reasoning_effort'].includes(k)))
    assert.deepEqual(params(calls[0].body), expected)
    await Array.fromAsync(chatStream([{ role: 'user', content: 'test' }]))
    assert.deepEqual(params(calls[1].body), {})
  }
})
test('自定义接口明确拒绝思考参数时兼容重试，限流和鉴权错误不重试', async () => {
  const custom = { ...own, disableThinking: true, model: 'unknown-chat' }
  const calls = provider(() => calls.length === 1 ? new Response('unknown parameter: thinking', { status: 400 }) : reply(marks.join('\n')))
  await streamDianjing(req, custom, () => {})
  assert.deepEqual(calls[0].body.thinking, { type: 'disabled' })
  assert.equal(calls[1].body.enable_thinking, false)
  assert.equal(calls[1].body.thinking, undefined)
  for (const status of [401, 429, 500, 400]) {
    const rejected = provider(() => new Response('invalid request', { status }))
    await assert.rejects(streamDianjing(req, custom, () => {}))
    assert.equal(rejected.length, 1)
  }
})
