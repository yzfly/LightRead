// 存的提示词 (issue #34): 保存前检查 / 新建与修改 / 删除与排序 / 存档与同步来的值整理 / 归入设置同步。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AI_PROMPT_CONTENT_MAX, AI_PROMPT_NAME_MAX, AI_PROMPTS_MAX,
  aiPromptProblem, moveAiPrompt, newAiPromptId, normalizeAiPrompts, removeAiPrompt, saveAiPrompt,
} from '../src/services/aiPrompts.ts'
import { SETTING_CLASSES } from '../src/services/sync/settingsSync.ts'
import { settingsDefaults } from '../src/stores/settings.ts'

const a = { id: 'a', name: '要点', content: '总结本章要点' }
const b = { id: 'b', name: '人物', content: '列出出场人物' }
const c = { id: 'c', name: '提问', content: '给我出三道题' }

test('保存前检查: 名字和内容都要有, 不超长, 新建时不超条数', () => {
  assert.equal(aiPromptProblem({ name: '  ', content: 'x' }, []), 'nameEmpty')
  assert.equal(aiPromptProblem({ name: 'x', content: ' \n ' }, []), 'contentEmpty')
  assert.equal(aiPromptProblem({ name: 'x'.repeat(AI_PROMPT_NAME_MAX + 1), content: 'x' }, []), 'nameTooLong')
  assert.equal(aiPromptProblem({ name: 'x', content: 'x'.repeat(AI_PROMPT_CONTENT_MAX + 1) }, []), 'contentTooLong')
  assert.equal(aiPromptProblem({ name: 'x', content: 'y' }, [a]), null)
  const full = Array.from({ length: AI_PROMPTS_MAX }, (_, i) => ({ id: `p${i}`, name: `n${i}`, content: 'c' }))
  assert.equal(aiPromptProblem({ name: 'x', content: 'y' }, full), 'tooMany')
  // 满了也能改已有的
  assert.equal(aiPromptProblem({ name: 'x', content: 'y' }, full, 'p3'), null)
})

test('新建加在最后, 去掉首尾空白; 修改原地换, 不动 id 和次序; 不改原数组', () => {
  const list = [a, b]
  const added = saveAiPrompt(list, { name: ' 提问 ', content: ' 出题 \n' }, undefined, () => 'new1')
  assert.deepEqual(added, [a, b, { id: 'new1', name: '提问', content: '出题' }])
  assert.deepEqual(list, [a, b])
  const edited = saveAiPrompt(added, { name: '要点2', content: '新的内容' }, 'a')
  assert.deepEqual(edited.map(p => p.id), ['a', 'b', 'new1'])
  assert.deepEqual(edited[0], { id: 'a', name: '要点2', content: '新的内容' })
  // 要改的那条已经被别处 (同步) 删了: 当新的存, 不丢读者写的字
  const gone = saveAiPrompt([b], { name: '要点', content: '内容' }, 'a', () => 'again')
  assert.deepEqual(gone.map(p => p.id), ['b', 'again'])
})

test('删除与排序', () => {
  assert.deepEqual(removeAiPrompt([a, b, c], 'b'), [a, c])
  assert.deepEqual(removeAiPrompt([a], 'zz'), [a])
  assert.deepEqual(moveAiPrompt([a, b, c], 'c', -1).map(p => p.id), ['a', 'c', 'b'])
  assert.deepEqual(moveAiPrompt([a, b, c], 'a', 1).map(p => p.id), ['b', 'a', 'c'])
  assert.deepEqual(moveAiPrompt([a, b, c], 'a', -1).map(p => p.id), ['a', 'b', 'c'])
  assert.deepEqual(moveAiPrompt([a, b, c], 'c', 1).map(p => p.id), ['a', 'b', 'c'])
})

test('id 每次不同', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newAiPromptId()))
  assert.equal(ids.size, 200)
  assert.notEqual(newAiPromptId(1, 0.1), newAiPromptId(1, 0.2))
})

test('存档 / 同步来的值: 坏的丢掉, 重复 id 留第一条, 超长截断, 超条数丢掉', () => {
  assert.deepEqual(normalizeAiPrompts(undefined), [])
  assert.deepEqual(normalizeAiPrompts('x'), [])
  assert.deepEqual(normalizeAiPrompts({ a }), [])
  assert.deepEqual(normalizeAiPrompts([
    null, 1, 'x', { id: '', name: 'n', content: 'c' }, { id: 'n1', name: 3, content: 'c' }, { name: 'n', content: 'c' },
    { id: 'e', name: '  ', content: 'c' }, a, { ...a, name: '重复' }, { id: 'l', name: 'x'.repeat(99), content: ` ${'y'.repeat(AI_PROMPT_CONTENT_MAX + 5)} ` },
  ]), [a, { id: 'l', name: 'x'.repeat(AI_PROMPT_NAME_MAX), content: 'y'.repeat(AI_PROMPT_CONTENT_MAX) }])
  const many = Array.from({ length: AI_PROMPTS_MAX + 7 }, (_, i) => ({ id: `p${i}`, name: 'n', content: 'c' }))
  assert.equal(normalizeAiPrompts(many).length, AI_PROMPTS_MAX)
})

test('默认没有提示词; 整组随设置同步', () => {
  assert.deepEqual(settingsDefaults().aiPrompts, [])
  assert.equal(SETTING_CLASSES.aiPrompts, 'sync')
})
