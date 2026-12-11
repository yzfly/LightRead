// 划词「AI 解读」的提示词: 默认 / 自定义 / {text} 占位 (src/services/explainPrompt.ts)
import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultExplainInstruction, explainPrompt } from '../src/services/explainPrompt.ts'

test('no custom prompt: the default instruction, then the quoted selection', () => {
  assert.equal(explainPrompt('正义', 'zh'), `${defaultExplainInstruction('zh')}\n\n「正义」`)
  assert.equal(explainPrompt('justice', 'en', '   '), `${defaultExplainInstruction('en')}\n\n"justice"`)
})

test('custom prompt without a slot: selection is appended', () => {
  assert.equal(explainPrompt('正义', 'zh', ' 用三句话讲给小学生听 \n'), '用三句话讲给小学生听\n\n「正义」')
})

test('custom prompt with {text}: every slot is filled, nothing appended', () => {
  assert.equal(explainPrompt('正义', 'zh', '先翻译「{text}」成英文, 再解释 {text} 的词源'), '先翻译「正义」成英文, 再解释 正义 的词源')
})

test('a selection that itself contains {text} or $ signs is inserted literally', () => {
  assert.equal(explainPrompt('a {text} $& $1 b', 'zh', '解释: {text}'), '解释: a {text} $& $1 b')
})
