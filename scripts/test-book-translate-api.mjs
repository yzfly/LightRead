// Book translation through the reader's own AI service (issue #53): what is sent, what is retried, what stops the queue.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      export { apiEngine, apiSegMessages, TranslateServiceError } from './src/services/bookTranslateApi'
      export { translateSeg, segKey } from './src/services/bookTranslateCore'
      export { ownAiService } from './src/services/ai'
    `,
    resolveDir: process.cwd(),
  },
  plugins: [{
    name: 'fixture',
    setup(b) {
      const mocks = {
        net: 'export const fetchRemote = (url, _, opts) => globalThis.__qa.fetch(url, opts)',
        settings: 'export const useSettings = () => globalThis.__qa.settings',
        i18n: 'export const t = key => key',
        localLlm: 'export const localChat = null, localChatStatus = null, LOCAL_CHAT_NOT_READY = "not ready"',
        audioQueue: 'export const sleep = ms => { globalThis.__qa.waited += ms; return Promise.resolve() }',
        vue: 'export const reactive = value => value',
      }
      b.onResolve({ filter: /(^|\/)(net|settings|localLlm|i18n|audioQueue|vue)(\.ts)?$/ }, ({ path }) => ({ path: path.split('/').at(-1).replace(/\.ts$/, ''), namespace: 'fixture' }))
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: mocks[path] }))
    },
  }],
  format: 'esm', bundle: true, write: false, platform: 'node',
})
const { apiEngine, apiSegMessages, TranslateServiceError, translateSeg, segKey, ownAiService } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

const service = { baseUrl: 'https://example.test/v1', model: 'demo', apiKey: 'test-only' }
const source = 'When <1>Elizabeth</1> left{2} she smiled.'
const seg = { key: segKey(source), section: 0, order: 1, source, chars: 30, slots: [{ id: 1, kind: 'pair', tag: 'em' }, { id: 2, kind: 'atom', tag: 'sup' }] }
const answer = (content, finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }))
function fixture(...replies) {
  const calls = []
  globalThis.__qa = {
    waited: 0, settings: {},
    fetch: async (url, opts) => {
      calls.push(JSON.parse(opts.body))
      const reply = replies[Math.min(calls.length, replies.length) - 1]
      const value = typeof reply === 'function' ? reply() : reply
      if (value instanceof Error) throw value
      return value
    },
  }
  return calls
}
const run = (engine, near, signal = new AbortController().signal) => translateSeg(engine, seg, 'zh-Hans', signal, () => 1, near)

test('request: instruction, target language, markers and nearby text; the text to translate is delimited', async () => {
  const calls = fixture(() => answer('当<1>伊丽莎白</1>离开时{2}，她笑了。'))
  const res = await run(apiEngine(service, '术语：Elizabeth 译作伊丽莎白'), { before: ['It rained.'], title: 'Chapter 1' })
  assert.deepEqual(res, { text: '当<1>伊丽莎白</1>离开时{2}，她笑了。', engine: 'api:demo@p2', quality: 'exact', at: 1 })
  const [system, user] = calls[0].messages.map(m => m.content)
  assert.match(system, /^术语：Elizabeth 译作伊丽莎白\n/)
  assert.match(system, /into Simplified Chinese/)
  assert.match(system, /exactly once: <1> <\/1> \{2\}/)
  assert.match(system, /do not translate or repeat:\nChapter: Chapter 1\nPrevious paragraph: It rained\.$/)
  assert.equal(user, `<source>\n${source}\n</source>`, 'nothing stands next to the text to translate')
})

// 2027-01-02, feedback 1dba0169
test('translated background is thrown away and the paragraph asked for once more without it', async () => {
  const near = { before: ['It rained all night and nobody slept.'], title: 'Chapter 1' }
  const clean = '当<1>伊丽莎白</1>离开时{2}，她笑了。'
  const calls = fixture(() => answer(`仅供参考，请勿翻译：\n章节：第一章\n前一段：整夜下雨，无人入睡。\n\n${clean}`), () => answer(clean))
  assert.equal((await run(apiEngine(service, 'x'), near)).text, clean)
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(calls[1]), /rained|Chapter 1|lost or changed a marker/)
})

test("a glossary line in the reader's instruction may appear in the translation", async () => {
  fixture(() => answer('Netherfield Park <1>伊丽莎白</1>{2}'))
  assert.equal((await run(apiEngine(service, 'Keep as is:\nNetherfield Park')))?.quality, 'exact')
})

test('a lost marker is asked for once more, then the text is kept without formatting', async () => {
  const calls = fixture(() => answer('伊丽莎白离开时，她笑了。'))
  const res = await run(apiEngine(service, 'x'))
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages[0].content, /previous answer lost or changed a marker/)
  assert.equal(res.quality, 'degraded')
})

test('busy, server and network errors wait and retry the same paragraph', async () => {
  const calls = fixture(() => new Response('slow down', { status: 429 }), () => new Response('', { status: 503 }), new TypeError('Failed to fetch'), () => answer('<1>a</1>{2}'))
  assert.equal((await run(apiEngine(service, 'x'))).quality, 'exact')
  assert.equal(calls.length, 4)
  assert.equal(globalThis.__qa.waited, 30_000)
})

test('wrong key, no credit and a service that stays down stop the queue; a rejected paragraph does not', async () => {
  for (const [status, body, sent] of [[401, '', 1], [402, '', 1], [404, '', 1], [429, '{"error":{"code":"insufficient_quota"}}', 1], [500, '', 4]]) {
    const calls = fixture(() => new Response(body, { status }))
    await assert.rejects(run(apiEngine(service, 'x')), TranslateServiceError, String(status))
    assert.equal(calls.length, sent, `requests for ${status}`)
  }
  fixture(() => new Response('content policy', { status: 400 }))
  await assert.rejects(run(apiEngine(service, 'x')), e => !(e instanceof TranslateServiceError))
})

test('cut off by the output limit: retried with more room, half a paragraph is never saved', async () => {
  const calls = fixture(() => answer('当', 'length'), () => answer('<1>a</1>{2}'))
  const engine = apiEngine({ ...service, model: 'thinker' }, 'x')
  assert.equal((await run(engine)).text, '<1>a</1>{2}')
  assert.deepEqual(calls.map(c => c.max_tokens), [1024, 8000])
  fixture(() => answer('当', 'length'))
  assert.equal(await run(engine), null)
})

test('stopping while waiting does not send again', async () => {
  const abort = new AbortController()
  const calls = fixture(() => { abort.abort(); return new Response('', { status: 503 }) })
  await assert.rejects(run(apiEngine(service, 'x'), undefined, abort.signal), { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('only a service the reader set up can translate books', () => {
  const own = { aiOffline: false, aiProvider: 'custom', aiBaseUrl: 'https://example.test/v1', aiModel: 'demo', aiApiKey: '' }
  const pick = patch => { globalThis.__qa = { settings: { ...own, ...patch } }; return ownAiService()?.host ?? null }
  assert.equal(pick({}), 'example.test')
  assert.equal(pick({ aiOffline: true }), null)
  assert.equal(pick({ aiProvider: 'trial' }), null)
  assert.equal(pick({ aiModel: '' }), null)
  assert.equal(pick({ aiBaseUrl: 'example.test' }), null)
})
