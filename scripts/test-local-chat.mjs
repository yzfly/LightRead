// 本机对话模型 (Qwen3.5): 用哪个模型 / 消息裁进上下文 / 去思考块 (src/services/localChatCore.ts)
import test from 'node:test'
import assert from 'node:assert/strict'
import { chatCharBudget, chatModelStatus, chatModels, fitChatMessages, pickChatModel, stripThink } from '../src/services/localChatCore.ts'
import { isLocalAddress, resolveAiState } from '../src/services/aiChatCore.ts'

const m = (id, size, extra = {}) => ({ id, kind: 'chat', size, installed: false, supported: true, crashed: false, recommended: false, speed: null, ...extra })

test('chat models are listed small to large, other kinds left out', () => {
  const list = chatModels([m('b', 2), { ...m('t', 1), kind: 'translate' }, m('a', 1)])
  assert.deepEqual(list.map(x => x.id), ['a', 'b'])
})

test('the model in use: the chosen one if downloaded, else the recommended, else the smallest downloaded', () => {
  const small = m('s', 1, { installed: true })
  const mid = m('m', 2, { installed: true, recommended: true })
  const big = m('l', 3)
  assert.equal(pickChatModel([small, mid, big], 's').id, 's')
  assert.equal(pickChatModel([small, mid, big], 'l').id, 'm', '选的还没下载: 用推荐的')
  assert.equal(pickChatModel([small, { ...mid, crashed: true }, big], 'm').id, 's', '闪退停用的不用')
  assert.equal(pickChatModel([m('s', 1), big], ''), undefined)
})

test('messages are fitted: system and the current question stay, history kept newest first', () => {
  const sys = { role: 'system', content: '系'.repeat(100) }
  const turns = []
  for (let i = 0; i < 6; i++) turns.push({ role: 'user', content: `问${i}` + '问'.repeat(98) }, { role: 'assistant', content: `答${i}` + '答'.repeat(98) })
  const last = { role: 'user', content: '最后的问题' }
  const out = fitChatMessages([sys, ...turns, last], 600)
  assert.equal(out[0].role, 'system')
  assert.deepEqual(out.at(-1), last)
  assert.equal(out[1].role, 'user', '历史从用户的话开始')
  assert.ok(out[1].content.startsWith('问4') || out[1].content.startsWith('问5'), out[1].content.slice(0, 3))
  assert.ok(out.reduce((n, x) => n + x.content.length, 0) <= 600)
  // 一条很长的问题: 留头留尾
  const long = fitChatMessages([{ role: 'user', content: '头' + '长'.repeat(5000) + '尾' }], 1000)
  assert.equal(long.length, 1)
  assert.ok(long[0].content.length <= 1003 && long[0].content.startsWith('头') && long[0].content.endsWith('尾'))
  assert.deepEqual(fitChatMessages([{ role: 'user', content: '  ' }], 100), [])
})

test('budget leaves room for the answer; think blocks are removed', () => {
  assert.ok(chatCharBudget(4096, 768) < 4096 - 768)
  assert.equal(chatCharBudget(512, 768), 600)
  assert.equal(stripThink('<think>\n\n</think>\n\n答案'), '答案')
  assert.equal(stripThink('\n</think>\n\n答案'), '答案')
  assert.equal(stripThink('没有思考块'), '没有思考块')
})

test('offline AI status: checking until the native side answered, then ready / missing / crashed / unavailable', () => {
  const env = { loaded: true, available: true }
  const small = m('s', 1, { installed: true })
  assert.equal(chatModelStatus({ loaded: false, available: false }, [], ''), 'checking')
  assert.equal(chatModelStatus({ loaded: true, available: false }, [small], ''), 'unavailable', '这个版本不带引擎')
  assert.equal(chatModelStatus(env, [small, m('l', 3)], 'l'), 'ready', '选的那档没下载, 有别的能用')
  assert.equal(chatModelStatus(env, [m('s', 1), m('l', 3)], ''), 'missing')
  assert.equal(chatModelStatus(env, [{ ...small, crashed: true }, m('l', 3)], 's'), 'crashed')
  assert.equal(chatModelStatus(env, [m('s', 1, { supported: false }), m('l', 3, { supported: false })], ''), 'unavailable', '一档都带不动')
})

test('who answers: offline AI only on the device that chose it, a temporary built-in fallback, cloud setup', () => {
  const cloud = { id: 'trial', baseUrl: 'https://lightread-ai.jiangshu.ai/v1', model: 'deepseek-ai/DeepSeek-V4-Flash', apiKey: '', needsKey: false }
  const base = { offline: false, local: 'unavailable', trialFallback: false, cloud }
  assert.deepEqual(resolveAiState(base), { kind: 'ready', service: 'trial', online: true, fallback: false })
  assert.deepEqual(resolveAiState({ ...base, offline: true, local: 'ready' }), { kind: 'ready', service: 'local', online: false, fallback: false })
  assert.deepEqual(resolveAiState({ ...base, offline: true, local: 'checking' }), { kind: 'checking' })
  for (const problem of ['missing', 'crashed', 'unavailable']) {
    assert.deepEqual(resolveAiState({ ...base, offline: true, local: problem }), { kind: 'offline', problem })
    // 读者选了「临时用内置 AI」: 联网回答, 并标明是临时的
    assert.deepEqual(resolveAiState({ ...base, offline: true, local: problem, trialFallback: true }), { kind: 'ready', service: 'trial', online: true, fallback: true })
  }
  // 离线 AI 准备好以后不再用临时的内置 AI
  assert.equal(resolveAiState({ ...base, offline: true, local: 'ready', trialFallback: true }).service, 'local')
  const key = { id: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen3-8B', apiKey: '', needsKey: true }
  assert.deepEqual(resolveAiState({ ...base, cloud: key }), { kind: 'setup' })
  assert.equal(resolveAiState({ ...base, cloud: { ...key, apiKey: 'sk-1' } }).kind, 'ready')
  assert.deepEqual(resolveAiState({ ...base, cloud: { ...cloud, id: 'custom', baseUrl: ' ' } }), { kind: 'setup' })
  const ollama = { id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: '', needsKey: false }
  assert.equal(resolveAiState({ ...base, cloud: ollama }).online, false, '装在这台电脑上的服务不算联网')
})

test('loopback addresses count as not online; anything else does', () => {
  for (const url of ['http://127.0.0.1:11434/v1', 'http://localhost:8080', 'http://[::1]:11434/v1', 'http://0.0.0.0:1234/v1', ' HTTP://LOCALHOST/v1 ']) assert.ok(isLocalAddress(url), url)
  for (const url of ['https://api.deepseek.com', 'http://192.168.1.5:11434/v1', 'https://localhost.example.com/v1', 'http://127.0.0.1.evil.com/v1', '']) assert.ok(!isLocalAddress(url), url)
})
