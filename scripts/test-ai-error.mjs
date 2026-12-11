// AI 请求出错时给读者看的话 (src/services/aiErrorCore.ts): 状态码 / 超时 / 断网 / 额度认成读者能处理的几种情况
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiErrorText, explainAiError } from '../src/services/aiErrorCore.ts'

const key = raw => explainAiError(new Error(raw)).key

test('wrong key, unknown AI name, rate and quota are told apart by status and code', () => {
  assert.equal(key('401 {"error":{"message":"Invalid token"}}'), 'ai.errKey')
  assert.equal(key('403 Forbidden'), 'ai.errKey')
  assert.equal(key('404 {"error":{"message":"model not found"}}'), 'ai.errNotFound')
  assert.equal(key('429 {"error":{"message":"今日试用额度已用完。","code":"quota"}}'), 'ai.errQuota')
  assert.equal(key('429 {"error":{"message":"今日内置通道总额度已用完。","code":"budget"}}'), 'ai.errQuota')
  assert.equal(key('429 {"error":{"message":"试用通道限速","code":"rate"}}'), 'ai.errRate')
  assert.equal(key('429 Too Many Requests'), 'ai.errRate')
})

test('timeouts, no network and a paused offline AI', () => {
  assert.deepEqual(explainAiError(new Error('timeout 20s')), { key: 'ai.errTimeout', params: { n: 20 }, detail: 'timeout 20s' })
  assert.equal(key('Failed to fetch'), 'ai.errNetwork')
  assert.equal(key('NetworkError when attempting to fetch resource.'), 'ai.errNetwork')
  assert.equal(key('LOCAL_LLM_CRASHED'), 'ai.errLocalCrashed')
})

test('anything else keeps only what the service said, without the status code or JSON', () => {
  assert.deepEqual(explainAiError(new Error('500 {"error":{"message":"QA upstream down"}}')), { detail: 'QA upstream down' })
  assert.deepEqual(explainAiError(new Error('502 Bad Gateway')), { detail: 'Bad Gateway' })
  assert.deepEqual(explainAiError('离线 AI 还没下载'), { detail: '离线 AI 还没下载' })
  assert.equal(explainAiError(new Error('500 ' + 'x'.repeat(400))).detail.length, 160)
})

test('text for the reader: the sentence for a known case, the service message otherwise', () => {
  const t = (k, p) => `${k}${p ? JSON.stringify(p) : ''}`
  assert.equal(aiErrorText(new Error('timeout 90s'), t), 'ai.errTimeout{"n":90}')
  assert.equal(aiErrorText(new Error('500 {"error":{"message":"QA upstream down"}}'), t), 'QA upstream down')
})
