// 正文翻译 (原双语对照, issue #23; 2026-12 并入整本翻译): 哪些段落要翻 / 翻成什么 / 段落指纹 / 其他遍历正文的模块跳过译文。
// 排队、缓存、整本进度见 test:book-translate。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  INERT_ATTR,
  isInertNode,
  paragraphHash,
  paragraphTarget,
} from '../src/services/bilingualCore.ts'

test('英文段落在中文界面默认译成简体中文; 中文段落不译成中文', () => {
  const en = 'It was the best of times, it was the worst of times, it was the age of wisdom.'
  assert.equal(paragraphTarget(en, 'auto', 'zh'), 'zh-Hans')
  assert.equal(paragraphTarget(en, 'zh-Hant', 'zh'), 'zh-Hant')
  assert.equal(paragraphTarget('正义是强者的利益。', 'zh-Hans', 'zh'), null)
  assert.equal(paragraphTarget('正义是强者的利益。', 'zh-Hant', 'zh'), null, '简繁互转交给「简繁转换」')
  // 自动目标: 中文书译成英文 (与划词翻译一致)
  assert.equal(paragraphTarget('正义是强者的利益。', 'auto', 'zh'), 'en')
})

test('目标是英文时英文段落不翻, 法文段落照翻', () => {
  assert.equal(paragraphTarget('The quick brown fox jumps over the lazy dog and the cat.', 'en', 'zh'), null)
  assert.equal(paragraphTarget('La justice est l’avantage du plus fort, dit Thrasymaque.', 'en', 'zh'), 'en')
})

test('没有文字、太短的段落不翻', () => {
  assert.equal(paragraphTarget('', 'auto', 'zh'), null)
  assert.equal(paragraphTarget('  12  ', 'auto', 'zh'), null)
  assert.equal(paragraphTarget('* * *', 'auto', 'zh'), null)
  assert.equal(paragraphTarget('I', 'auto', 'zh'), null)
  assert.equal(paragraphTarget('Chapter 1', 'auto', 'zh'), 'zh-Hans', '章节标题也翻')
})

test('段落指纹: 空白差异不影响, 内容不同则不同', () => {
  const a = 'Call me Ishmael.  Some years ago'
  assert.equal(paragraphHash(a), paragraphHash(' Call me Ishmael. Some years ago\n'))
  assert.notEqual(paragraphHash(a), paragraphHash('Call me Ishmael. Some years ago.'))
})

test('isInertNode: 自身或祖先带标记即为插入的译文', () => {
  const el = (attrs, parent = null) => ({ nodeType: 1, parentElement: parent, hasAttribute: n => attrs.includes(n) })
  const span = el([INERT_ATTR], el([]))
  const text = { nodeType: 3, parentElement: span }
  assert.equal(isInertNode(text), true)
  assert.equal(isInertNode(span), true)
  assert.equal(isInertNode({ nodeType: 3, parentElement: el([]) }), false)
  assert.equal(isInertNode(null), false)
})

test('遍历正文的模块都跳过译文 (听书 / 打字机 / 点睛 / 简繁转换 / 选段)', () => {
  for (const [file, needle] of [
    ['src/services/readAloud.ts', 'INERT_ATTR'],
    ['src/services/readingModes/blocks.ts', 'INERT_ATTR'],
    ['src/services/dianjing/textModel.ts', 'INERT_ATTR'],
    ['src/services/zhConvert.ts', 'isInertNode'],
    ['src/services/selectParagraph.ts', 'isInertNode'],
  ]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.ok(src.includes(needle), `${file} 要跳过双语译文`)
  }
})

test('正文翻译只走本机模型 (不联网、不计账号额度)', () => {
  const src = readFileSync(new URL('../src/services/bookTranslate.ts', import.meta.url), 'utf8')
  assert.match(src, /localGenerate\(/)
  assert.doesNotMatch(src, /translateText\(|translateLocal\(|chatStream\(|fetch\(/)
})

test('四份字典都有正文翻译文案', () => {
  const keys = ['reader.translate', 'reader.translateBilingual', 'reader.translateOnly', 'reader.translateNeedsModel', 'reader.translatePlainOnly', 'reader.translateFailed', 'reader.translateBook', 'bookModel.offer']
  for (const f of ['src/i18n/zh.ts', 'src/i18n/en.ts', 'src/mobile/i18n/zh.ts', 'src/mobile/i18n/en.ts']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    for (const k of keys) assert.ok(src.includes(`'${k}':`), `${f} 缺 ${k}`)
  }
})

test('仅译文时开始听书, 两个阅读页都提示读的是原文 (显示方式按书记, 看这本书的)', () => {
  for (const f of ['src/views/ReaderView.vue', 'src/mobile/views/ReaderView.vue']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    const start = src.slice(src.indexOf('async function startTTS'), src.indexOf('function pauseTTS'))
    assert.match(start, /tr\.state\.view === 'translation'\) toast\(t\('reader\.listenReadsOriginal'\)\)/, f)
  }
})
