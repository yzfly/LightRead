// 划词「AI 解读」的提示词: 默认 / 自定义 / {text} 占位 (src/services/explainPrompt.ts)
import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultExplainInstruction, explainPrompt, placeSelectionCard } from '../src/services/explainPrompt.ts'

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
