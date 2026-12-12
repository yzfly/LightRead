// 划词「AI 解读」的提示词: 默认 / 自定义 / {text} 占位 (src/services/explainPrompt.ts)
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultExplainInstruction, explainPrompt, explainPromptBox, explainPromptToSave, hasExplainSlot, leaveExplainPrompt,
  placeSelectionCard, syncExplainPrompt, typeExplainPrompt,
} from '../src/services/explainPrompt.ts'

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

test('the slot is also recognised as ｛text｝ (full-width), { text } and {TEXT}', () => {
  assert.equal(explainPrompt('正义', 'zh', '用一句话解释｛text｝'), '用一句话解释正义')
  assert.equal(explainPrompt('正义', 'zh', '先说 { text } 的意思，再说｛ TEXT ｝的出处'), '先说 正义 的意思，再说正义的出处')
  assert.equal(explainPrompt('justice', 'en', 'Explain {Text} simply'), 'Explain justice simply')
  // 只有半个括号的不算, 选中的文字照旧接在最后
  assert.equal(explainPrompt('正义', 'zh', '解释 {text'), '解释 {text\n\n「正义」')
  assert.ok(hasExplainSlot('｛text｝') && hasExplainSlot('{ text }') && !hasExplainSlot('{texts}') && !hasExplainSlot('text'))
  // 连用两次也不会因为正则的 lastIndex 漏判
  assert.ok(hasExplainSlot('{text}') && hasExplainSlot('{text}'))
})

test('saving: blank or the default sentence means "use the default"', () => {
  const fallback = defaultExplainInstruction('zh')
  assert.equal(explainPromptToSave('', fallback), '')
  assert.equal(explainPromptToSave('   \n', fallback), '')
  assert.equal(explainPromptToSave(` ${fallback} `, fallback), '')
  assert.equal(explainPromptToSave('用三句话讲给小学生听', fallback), '用三句话讲给小学生听')
})

test('prompt box: deleting the last character leaves the box empty while typing; the default comes back only on leaving it (2026-12-11 回归)', () => {
  const fallback = defaultExplainInstruction('zh')
  let box = explainPromptBox('', fallback)
  assert.equal(box.draft, fallback, '没改过时框里就是默认的那句')
  box = typeExplainPrompt('讲', fallback)
  assert.deepEqual(box, { draft: '讲', saved: '讲', editing: true })
  // 删掉最后一个字: 设置存成空 (用默认), 存下的值回到输入框的监听里, 框里仍是空的
  box = typeExplainPrompt('', fallback)
  assert.equal(box.saved, '')
  box = syncExplainPrompt(box, box.saved, fallback)
  assert.equal(box.draft, '', '不会被默认的那句立刻填回来')
  box = typeExplainPrompt('用一句话解释 {text}', fallback)
  assert.equal(box.draft, '用一句话解释 {text}')
  // 离开输入框时还空着才显示默认的那句
  box = leaveExplainPrompt(typeExplainPrompt('', fallback), fallback)
  assert.deepEqual(box, { draft: fallback, saved: '', editing: false })
  // 没在输入时, 同步来的新提示词直接显示
  assert.equal(syncExplainPrompt(box, '同步来的提示词', fallback).draft, '同步来的提示词')
})

// ---- 划词翻译 / 解读浮卡的位置 ----

/** 卡片在屏幕上占的竖直范围 (按 top / bottom 与最大高度) */
const span = (p, viewH) => p.top !== undefined ? [p.top, p.top + p.maxHeight] : [viewH - p.bottom - p.maxHeight, viewH - p.bottom]

test('explain card: below a selection in the upper half, above one in the lower half, never off screen', () => {
  const phone = { width: 393, height: 852 }
  const width = 361
  // 上半屏: 放在选区下面
  const upper = placeSelectionCard({ x: 200, top: 180, bottom: 230 }, phone, width)
  assert.equal(upper.top, 240)
  assert.equal(upper.maxHeight, Math.round(852 * 0.46))
  // 下半屏: 放在选区上面, 卡片往上长, 不压住选中的文字 (以前只留 240px, 卡片能有屏幕的 46%, 会跑出屏幕)
  const lower = placeSelectionCard({ x: 200, top: 600, bottom: 660 }, phone, width)
  assert.equal(lower.top, undefined)
  assert.equal(lower.bottom, 852 - 590)
  const [from, to] = span(lower, 852)
  assert.ok(from >= 12 && to <= 600, JSON.stringify(lower))
  // 选中了一大段, 上下都挤: 贴屏幕底边, 压住一部分选区 (卡片里有原文)
  assert.deepEqual(placeSelectionCard({ x: 200, top: 100, bottom: 760 }, phone, width), { left: 200 - 361 / 2, bottom: 12, maxHeight: Math.round(852 * 0.46) })
  // 左右按卡片实际宽度留在屏幕里
  assert.equal(placeSelectionCard({ x: 380, top: 100, bottom: 120 }, phone, width).left, 393 - 361 - 12)
  assert.equal(placeSelectionCard({ x: 0, top: 100, bottom: 120 }, phone, width).left, 12)
  for (let y = 0; y < 820; y += 37) {
    for (const h of [20, 80, 300]) {
      const p = placeSelectionCard({ x: y % 393, top: y, bottom: Math.min(852, y + h) }, phone, width)
      const [a, b] = span(p, 852)
      assert.ok(a >= 12 - 1e-9 && b <= 852 - 12 + 1e-9 && p.maxHeight > 0, JSON.stringify({ y, h, p }))
      assert.ok(p.left >= 12 && p.left + width <= 393 - 12 + 1e-9)
    }
  }
})
