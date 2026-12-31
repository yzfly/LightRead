// 阅读页 AI 对话 (src/composables/useReaderChat.ts, 桌面与 App 共用): 正在回答时再问 / AI 没准备好时问题先存着 /
// 离开阅读页停下回答、回到这本书对话还在 / 截断后「继续」接在同一条回答后面 / 本机模型加载中的提示。
// 用 esbuild 把组合函数连同 Vue 打成一个模块, 换掉 AI 服务等依赖 (假的 chatStream 可以卡住、出错、报告截断),
// 再用一个什么都不画的渲染器挂载 / 卸载组件, 触发 onBeforeUnmount。
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 换掉的依赖: 按 import 路径 (去掉 ../ 前缀与 .ts) 对应 */
const STUBS = {
  'services/ai': `
    import { reactive, ref } from 'vue'
    export const aiSession = reactive({ trialFallback: false })
    export const stub = { state: ref({ kind: 'ready', service: 'trial', online: true, fallback: false }), replies: [], requests: [], aborted: 0 }
    export const aiState = () => stub.state.value
    const tick = () => new Promise(r => setTimeout(r, 0))
    export async function* chatStream(messages, signal, opts = {}) {
      stub.requests.push(messages)
      const reply = stub.replies.shift() ?? { pieces: ['好的。'] }
      const aborted = () => { stub.aborted++; return new DOMException('aborted', 'AbortError') }
      for (const [i, piece] of reply.pieces.entries()) {
        if (i === 0 && reply.before) await reply.before
        if (signal?.aborted) throw aborted()
        yield piece
        await tick()
      }
      // 卡住不动, 直到被停下
      if (reply.hang) await new Promise(resolve => signal.addEventListener('abort', resolve))
      if (signal?.aborted) throw aborted()
      if (reply.error) throw new Error(reply.error)
      opts.onDone?.({ truncated: !!reply.truncated })
    }`,
  'services/localLlm': `
    export const localLlm = { chatCtx: 4096 }
    export const local = { cold: true, retried: 0 }
    export const localChatCold = () => local.cold
    export async function retryLocalChat() { local.retried++ }`,
  'services/toast': 'export const toast = () => {}',
  'stores/settings': `export const useSettings = () => ({ language: 'zh' })`,
  'i18n/index': `export const t = (key, params) => params ? key + ' ' + JSON.stringify(params) : key`,
}

const stubPlugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, args => {
      const key = args.path.replace(/^(\.\.\/)+/, '').replace(/\.ts$/, '')
      return key in STUBS && args.importer.includes('/src/') ? { path: key, namespace: 'stub' } : undefined
    })
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: STUBS[args.path], loader: 'js', resolveDir: ROOT }))
  },
}

const bundle = await build({
  stdin: {
    contents: `export { useReaderChat } from './src/composables/useReaderChat.ts'
      export { stub } from 'stub-ai'
      export { local } from 'stub-local'
      export { aiSession } from 'stub-ai'
      export { createRenderer, defineComponent, nextTick } from 'vue'`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  plugins: [{
    name: 'entry-stubs',
    setup(b) {
      // 测试自己也要拿到同一份假的状态
      b.onResolve({ filter: /^stub-(ai|local)$/ }, args => ({ path: args.path === 'stub-ai' ? 'services/ai' : 'services/localLlm', namespace: 'stub' }))
    },
  }, stubPlugin],
  bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], write: false, logLevel: 'silent',
  define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false', 'process.env.NODE_ENV': '"production"' },
})
const mod = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const { useReaderChat, stub, local, aiSession, createRenderer, defineComponent, nextTick } = mod

// 什么都不画的渲染器: 只为挂载 / 卸载组件, 让 onBeforeUnmount 生效
const renderer = createRenderer({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, insert() {}, remove() {}, patchProp() {},
  parentNode: () => null, nextSibling: () => null,
})
function openBook(bookId, chapter) {
  let chat
  const app = renderer.createApp(defineComponent({ setup() { chat = useReaderChat(bookId, () => 'SYSTEM', undefined, chapter); return () => null } }))
  app.mount({})
  return { chat, close: () => app.unmount() }
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)) }
const ready = { kind: 'ready', service: 'trial', online: true, fallback: false }
const shape = turns => turns.map(x => x.role === 'user' ? ['user', x.label ?? x.content] : ['assistant', x.status, x.content])
let n = 0
const book = () => `book-${++n}`

test.beforeEach(() => {
  stub.state.value = ready
  stub.replies.length = 0
  stub.requests.length = 0
  stub.aborted = 0
  aiSession.trialFallback = false
})

test('asking while an answer is still being written stops it and asks the new question (划词「AI 解读」不再被丢掉)', async () => {
  const { chat, close } = openBook(book())
  stub.replies.push({ pieces: ['第一段'], hang: true }, { pieces: ['这段在说正义。'] })
  chat.ask('这一章讲了什么？')
  await settle()
  assert.equal(chat.streaming.value, true)
  chat.ask('请解读：「正义」', { label: '解读这段文字', quote: '正义' })
  await settle()
  assert.equal(stub.aborted, 1, '前一个回答的请求被取消')
  assert.deepEqual(shape(chat.turns.value), [
    ['user', '这一章讲了什么？'], ['assistant', 'stopped', '第一段'],
    ['user', '解读这段文字'], ['assistant', 'done', '这段在说正义。'],
  ])
  assert.equal(chat.turns.value[2].quote, '正义')
  assert.equal(stub.requests[1].at(-1).content, '请解读：「正义」', '发给模型的是完整的提问')
  close()
})

test('a question asked before AI is ready waits, then goes out once it is ready', async () => {
  const { chat, close } = openBook(book())
  stub.state.value = { kind: 'offline', problem: 'missing' }
  chat.ask('请解读：「正义」', { label: '解读这段文字', quote: '正义' })
  await settle()
  assert.equal(stub.requests.length, 0, '没准备好时不发, 不报错')
  assert.deepEqual(chat.pending.value, { content: '请解读：「正义」', label: '解读这段文字', quote: '正义' })
  assert.equal(chat.turns.value.length, 0)
  // 读者点了「临时用内置 AI」等, 变成能用了
  chat.useTrialForNow()
  assert.equal(aiSession.trialFallback, true)
  stub.state.value = { ...ready, fallback: true }
  await settle()
  assert.equal(chat.pending.value, null)
  assert.deepEqual(shape(chat.turns.value), [['user', '解读这段文字'], ['assistant', 'done', '好的。']])
  close()
})

test('a question kept while away is sent when the chat opens again (下载完模型回到书里)', async () => {
  const id = book()
  const first = openBook(id)
  stub.state.value = { kind: 'offline', problem: 'missing' }
  first.chat.ask('这本书讲什么？')
  first.close()
  // 去设置页下载好了, 回到这本书: 阅读页是新的, 等读者打开对话再发
  const again = openBook(id)
  assert.equal(stub.requests.length, 0)
  stub.state.value = { kind: 'ready', service: 'local', online: false, fallback: false }
  again.chat.flushPending()
  await settle()
  assert.deepEqual(shape(again.chat.turns.value), [['user', '这本书讲什么？'], ['assistant', 'done', '好的。']])
  again.close()
})

test('leaving the book stops the answer; coming back to it brings the conversation back, other books start empty', async () => {
  const id = book()
  const first = openBook(id)
  stub.replies.push({ pieces: ['写到一半'], hang: true })
  first.chat.ask('问题')
  await settle()
  first.close()
  await settle()
  assert.equal(stub.aborted, 1, '离开阅读页时停下生成 (本机模型同一时间只做一件事)')
  const back = openBook(id)
  assert.deepEqual(shape(back.chat.turns.value), [['user', '问题'], ['assistant', 'stopped', '写到一半']])
  assert.equal(back.chat.streaming.value, false)
  const other = openBook(book())
  assert.equal(other.chat.turns.value.length, 0)
  other.close()
  back.close()
})

test('a cut-off answer is marked and 「继续」 appends to the same answer', async () => {
  const { chat, close } = openBook(book())
  stub.replies.push({ pieces: ['第一部分，'], truncated: true })
  chat.ask('详细讲讲')
  await settle()
  const answer = chat.turns.value[1]
  assert.equal(answer.status, 'done')
  assert.equal(answer.truncated, true)
  stub.replies.push({ pieces: ['第二部分。'] })
  chat.continueAnswer()
  await settle()
  assert.equal(chat.turns.value.length, 2, '接在同一条回答后面, 不多出一问一答')
  assert.equal(answer.content, '第一部分，第二部分。')
  assert.equal(answer.truncated, false)
  const sent = stub.requests[1]
  assert.equal(sent.at(-2).content, '第一部分，', '前面的回答在历史里')
  assert.match(sent.at(-1).content, /停在这里[\s\S]*第一部分，/, '接着写的要求带上断开处')
  // 接着写失败: 已有的回答留着, 还能再点「继续」
  answer.truncated = true
  stub.replies.push({ pieces: [], error: 'boom' })
  chat.continueAnswer()
  await settle()
  assert.equal(answer.status, 'done')
  assert.equal(answer.truncated, true)
  assert.equal(answer.error, 'boom')
  assert.equal(answer.content, '第一部分，第二部分。')
  close()
})

test('the first on-device answer says the model is loading until text arrives', async () => {
  const { chat, close } = openBook(book())
  stub.state.value = { kind: 'ready', service: 'local', online: false, fallback: false }
  local.cold = true
  let release
  stub.replies.push({ pieces: ['你好'], before: new Promise(r => { release = r }) })
  chat.ask('你好')
  await settle()
  assert.equal(chat.turns.value[1].loading, true)
  release()
  await settle()
  assert.equal(chat.turns.value[1].loading, false)
  assert.equal(chat.turns.value[1].content, '你好')
  // 联网的回答没有这句
  stub.state.value = ready
  chat.ask('再问')
  assert.equal(chat.turns.value[3].loading, false)
  await settle()
  close()
})

test('offline AI becoming usable ends the temporary built-in fallback', async () => {
  const { chat, close } = openBook(book())
  chat.useTrialForNow()
  stub.state.value = { ...ready, fallback: true }
  await nextTick()
  assert.equal(aiSession.trialFallback, true)
  stub.state.value = { kind: 'ready', service: 'local', online: false, fallback: false }
  await nextTick()
  assert.equal(aiSession.trialFallback, false)
  await chat.retryOffline()
  assert.equal(local.retried, 1)
  close()
})

test('saved prompts attach only live material and never store it in ordinary or spoken history', async () => {
  let chapter = 'FIRST'
  let reads = 0
  const { chat, close } = openBook(book(), async () => {
    reads++
    return { text: chapter + '_BODY', notes: [chapter + '_NOTE'] }
  })
  const prompt = { name: 'Summary', content: 'SAVED_TASK' }
  chat.ask('ORDINARY')
  await settle()
  assert.equal(reads, 0)
  chat.askSaved(prompt)
  await settle()
  assert.equal(reads, 1)
  assert.equal(stub.requests[1].length, 2)
  assert.match(stub.requests[1][1].content, /FIRST_BODY.*FIRST_NOTE.*SAVED_TASK/s)
  assert.doesNotMatch(JSON.stringify([chat.turns.value, chat.spokenHistory(), chat.system()]), /FIRST_/)
  chapter = 'SECOND'
  chat.regenerate()
  await settle()
  assert.equal(reads, 2)
  assert.match(stub.requests[2][1].content, /SECOND_BODY.*SECOND_NOTE/s)
  assert.doesNotMatch(JSON.stringify(stub.requests[2]), /FIRST_|ORDINARY/)
  chat.ask('NEXT')
  await settle()
  assert.doesNotMatch(JSON.stringify(stub.requests[3]), /FIRST_|SECOND_/)
  close()
})

// 2026-12-31 feedback d48ffb76: a saved prompt written with {text} reached the AI with the bare placeholder.
test('d48ffb76 {text} in a saved prompt means the selected text, else the chapter', async () => {
  const slot = { id: 'p2', name: 'Review', content: 'Review this: ｛ TEXT ｝ and {{text}}' }
  const run = async (chapter, ...args) => {
    const id = Symbol('slot')
    const before = stub.requests.length
    const { chat, close } = openBook(id, chapter)
    if (args[1]) { chat.ask(args[1]); await settle() }
    chat.askSaved(slot, args[0])
    await settle()
    const sent = stub.requests.at(-1).at(-1).content
    const turn = chat.turns.value.filter(t => t.role === 'user').at(-1)
    close()
    assert.ok(stub.requests.length > before)
    assert.doesNotMatch(sent + turn.content, /[{｛]\s*text\s*[}｝]/i)
    assert.equal(turn.label, 'Review')
    return { sent, turn }
  }
  const material = async () => ({ text: 'BODY_A', notes: [] })
  const whole = await run(material)
  assert.match(whole.sent, /BODY_A/)
  assert.match(whole.turn.content, /本章正文/)
  assert.equal(whole.turn.quote, undefined)
  // Text selected next to the open panel (desktop) goes in literally, whatever it contains
  const picked = await run(material, ' $& picked ')
  assert.equal(picked.turn.content, 'Review this: $& picked and $& picked')
  assert.equal(picked.turn.quote, '$& picked')
  // The library assistant has no chapter
  assert.doesNotMatch((await run(undefined)).sent, /本章/)
  assert.match((await run(undefined, undefined, 'Hello')).sent, /上面的对话/)
})

test('no automatic delivery of saved prompt material after setup, service change or leaving a book', async () => {
  let resolve
  const prompt = { name: 'Summary', content: 'SAVED_TASK' }
  const { chat, close } = openBook(book(), () => new Promise(r => { resolve = r }))
  stub.state.value = { kind: 'setup' }
  chat.askSaved(prompt)
  assert.equal(chat.pending.value, null)
  stub.state.value = ready
  await settle()
  assert.equal(resolve, undefined)
  chat.askSaved(prompt)
  stub.state.value = { ...ready, service: 'custom' }
  resolve({ text: 'CANCEL', notes: [] })
  await settle()
  assert.equal(chat.streaming.value, false)
  chat.askSaved(prompt)
  close()
  resolve({ text: 'CANCEL', notes: [] })
  await settle()
  assert.equal(stub.requests.length, 0)
})
