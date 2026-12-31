// 整本翻译: 占位符协议 (校验 / 退化 / 收译文), 段落 ↔ 带占位符原文的往返 (真实 Chromium DOM),
// 缓存键稳定 (简繁转换 / 重排 / 改字号 / 双语译文), 翻译队列, 上下文预算, 旧双语缓存迁移, 译文库契约 (假实现 + Dexie),
// 按书记的显示方式与语言 (含升级迁移)、本来就是目标语言的书不翻、换上 Hy-MT3 后重翻退化译文、删掉一本书 / 全部译文。
// 原生译文库另见 cargo test translations (src-tauri/src/translations.rs)。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import {
  BOOK_RECORDS_KEY, CONTEXT_BEFORE_MAX, FOLLOW_AHEAD, GLOSSARY_MAX, LOW_BATTERY, SEG_PROTOCOL,
  acceptOutput, bookTarget, degrade, engineId, engineKeepsFormatting, etaSeconds, localSegPrompt, estimateTokens, fitContext, migrateBilingualEntries, packId, parseBookHash,
  parseBookRecords, powerPause, restoreOnOpen, restoredRun, runActive, runProgress, sameLanguage, segNeedsTranslation, strictPrompt, textLanguage, translateOffer, translateSeg, translationDone, updateBookRecord,
  BOOK_CTX_TOKENS, fatalModelError, segFits,
  SEG_MAX_CHARS, joinParts, planQueue, plainText, segKey, slotsIn, splitTagged, validatePlaceholders,
} from '../src/services/bookTranslateCore.ts'
import { paragraphHash } from '../src/services/bilingualCore.ts'
import { resolveChapterScope } from '../src/services/chapterScope.ts'

/** 旧双语对照缓存的键 (已删掉的 bilingualCore.entryKey): `语言:段落指纹` */
const entryKey = (text, lang) => `${lang}:${paragraphHash(text)}`

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENGINE = engineId('local', 'hy-mt3-1.8b-q4', 1)
const pair = (id, tag = 'em') => ({ id, kind: 'pair', tag })
const atom = (id, tag = 'a') => ({ id, kind: 'atom', tag })
const brk = id => ({ id, kind: 'break' })

// ---- 校验 ----

test('validatePlaceholders: 编号齐全、成对嵌套正确才算精确', () => {
  const seg = { slots: [pair(1), pair(2, 'a'), atom(3), brk(4)] }
  const cases = [
    ['<1>你</1>想<2>告诉</2>我{3}。{4}下一行', true],
    ['{3}<2>告诉</2>我，<1>你</1>{4}', true, '原样保留的元素与成对的都可以换位置'],
    ['< 1 >你</ 1 >想<2>告诉</2>我｛3｝{4}', true, '空格与全角括号归一'],
    ['<1><2>嵌套</2></1>{3}{4}', true, '原文没嵌套、译文嵌套也可以'],
    ['<1>你</1>想告诉我{3}{4}', 'missing'],
    ['<1>你</1>想<2>告诉</2>我{4}', 'missing', '丢了原样保留的元素'],
    ['<1>你</1>想<2>告诉</2>我{3}', 'missing', '丢了换行'],
    ['<1>你想<2>告诉</1>我</2>{3}{4}', 'nesting'],
    ['<1>你</1><1>再</1><2>告诉</2>{3}{4}', 'extra', '同一对出现两次'],
    ['<1>你</1><2>告诉</2>{3}{3}{4}', 'extra'],
    ['<1>你</1><2>告诉</2>{3}{4}{5}', 'extra', '原文没有的编号'],
    ['{1}你<2>告诉</2>{3}{4}', 'extra', '成对的写成了单个'],
    ['</1>你<1><2>告诉</2>{3}{4}', 'extra', '先闭后开'],
    ['<1>你<2>告诉</2>{3}{4}', 'missing', '没闭合'],
  ]
  for (const [out, want, why = out] of cases) {
    const got = validatePlaceholders(seg, out)
    if (want === true) assert.equal(got.ok, true, why)
    else assert.deepEqual(got, { ok: false, reason: want }, why)
  }
  assert.deepEqual(validatePlaceholders(seg, ' <1>你</1>＜2＞告诉＜/2＞{3}{4} '), { ok: true, text: '<1>你</1><2>告诉</2>{3}{4}' })
  assert.equal(validatePlaceholders({ slots: [] }, '没有格式的段落').ok, true)
})

test('degrade: 去掉成对格式, 原样保留的元素留在原处或补在段末, 丢了的换行不补', () => {
  const seg = { slots: [pair(1), atom(2, 'img'), atom(3), brk(4)] }
  assert.equal(degrade(seg, '<1>你</1好{3}啊'), '你</1好{3}啊{2}'.replace('</1', '</1'), '残缺的标记不算占位符, 当文字留着')
  assert.equal(degrade(seg, '你<1>好</1>{3}{3}啊<9>!'), '你好{3}啊!{2}', '重复的只留第一个, 未知编号去掉, 缺的按原文顺序补在段末')
  assert.equal(degrade(seg, '{4}一行'), '{4}一行{2}{3}')
  assert.equal(degrade(seg, '只剩文字'), '只剩文字{2}{3}', '换行 {4} 不补')
  assert.equal(degrade({ slots: [pair(1)] }, '{1}强调'), '强调', '成对的写成单个也去掉')
  // 退化结果本身满足「只有原样保留的元素」的校验
  const deg = degrade(seg, '<1>你</1>好')
  assert.equal(validatePlaceholders({ slots: [atom(2, 'img'), atom(3)] }, deg).ok, true)
})

test('acceptOutput: 精确 / 退化, 去掉「译文：」前缀; 空输出、抄了提示词的不收', () => {
  const seg = { source: '<1>You</1> want it.{2}', slots: [pair(1), atom(2)] }
  const prompt = `把下面的文本翻译成中文，不要额外解释。\n\n${seg.source}`
  assert.deepEqual(acceptOutput(seg, '译文：<1>你</1>好{2}\n', prompt, ENGINE, 5), { text: '<1>你</1>好{2}', engine: ENGINE, quality: 'exact', at: 5 })
  assert.deepEqual(acceptOutput(seg, '你好', prompt, ENGINE, 5), { text: '你好{2}', engine: ENGINE, quality: 'degraded', at: 5 })
  assert.equal(acceptOutput(seg, '  ', prompt, ENGINE, 5), null)
  assert.equal(acceptOutput(seg, '{2}', prompt, ENGINE, 5), null, '只有占位符没有文字')
  assert.equal(acceptOutput(seg, '把下面的文本翻译成中文，不要额外解释。<1>你</1>好{2}', prompt, ENGINE, 5), null, '抄了指令')
  const withBg = `【背景信息】\nIt is a truth universally acknowledged.\n\n${prompt}`
  assert.equal(acceptOutput(seg, '<1>你</1>好{2} It is a truth universally acknowledged.', withBg, ENGINE, 5), null, '抄了前文')
})

test('标识: 书籍指纹 / 译文包 / 引擎 / 段落键', () => {
  const h = 'a'.repeat(64)
  assert.equal(parseBookHash(h), h)
  assert.equal(parseBookHash('5f0c2b1e-uuid'), null, '本地书籍 id 不是指纹')
  assert.equal(parseBookHash('A'.repeat(64)), null)
  assert.equal(packId(parseBookHash(h), 'zh-Hans'), `${h}|zh-Hans`)
  assert.equal(ENGINE, 'local:hy-mt3-1.8b-q4@p1')
  assert.ok(segKey('<1>You</1> want').startsWith(`${SEG_PROTOCOL}:`))
  assert.notEqual(segKey('<1>You</1> want'), segKey('You want'), '格式不同是不同的段')
  assert.equal(plainText('<1>You</1> want{2} it'), 'You want it')
})

// ---- 超长段落 ----

test('splitTagged: 超长段落在句末拆成不超过上限的几块, 不拆开成对的占位符', () => {
  const sentence = '寶玉听了，帶著奶娘小廝們，一溜煙就出園來。'
  const long = `${sentence.repeat(20)}<1>${'他說：“這有何難。”'.repeat(10)}</1>{2}${sentence.repeat(20)}`
  const parts = splitTagged(long, 200)
  assert.ok(parts.length > 3)
  assert.equal(parts.join(''), long, '接起来就是原文')
  for (const p of parts) {
    assert.ok(plainText(p).length <= 200 || /<1>/.test(p), `过长: ${plainText(p).length}`)
    assert.ok(validatePlaceholders({ slots: slotsIn(p, [pair(1), atom(2)]) }, p).ok, `每块的占位符自成一体: ${p.slice(0, 30)}`)
  }
  assert.ok(parts.slice(0, -1).every(p => /[。”]$/.test(p)), '都在句末断开')
  assert.deepEqual(splitTagged('Short.'), ['Short.'])
  assert.deepEqual(splitTagged('x'.repeat(1500)).map(p => p.length), [600, 600, 300], '没有句末时硬断')
  assert.ok(splitTagged('A sentence here. '.repeat(100)).every(p => plainText(p).length <= SEG_MAX_CHARS))
  assert.equal(joinParts(['甲。', '乙。'], 'zh-Hans'), '甲。乙。')
  assert.equal(joinParts(['One.', 'Two.'], 'en'), 'One. Two.')
})

test('splitTagged: 整段都在格式里 (长斜体信件) 也拆到上限以内: 在句末先闭合再重开格式, 每块自成一体', () => {
  const body = 'It was a letter of some length, written in a careful hand. '.repeat(40)
  const long = `<1>${body}</1>{2}`
  const parts = splitTagged(long)
  assert.ok(parts.length > 3)
  for (const p of parts) {
    assert.ok(plainText(p).length <= SEG_MAX_CHARS, `过长: ${plainText(p).length}`)
    assert.ok(validatePlaceholders({ slots: slotsIn(p, [pair(1), atom(2)]) }, p).ok, `自成一体: ${p.slice(0, 40)}…${p.slice(-20)}`)
  }
  assert.ok(parts.slice(0, -1).every(p => /\.<\/1>$/.test(p)), '在句末断开, 断处闭合格式')
  assert.ok(parts.slice(1).every(p => p.startsWith('<1>')), '下一块重开格式')
  assert.equal(parts.map(p => plainText(p)).join(' '), plainText(long))
})

test('上下文: 送去的段落 (提示词 + 译文上限) 装得进模型的上下文, 装不下的不送; 闪退 / 没下载才算模型坏了', async () => {
  const seg = source => ({ key: segKey(source), section: 0, order: 0, source, chars: plainText(source).length, slots: [] })
  assert.equal(segFits(seg('Short.'), 'zh-Hans'), true)
  assert.equal(segFits(seg('word '.repeat(3000)), 'zh-Hans'), false)
  assert.equal(segFits(seg('字'.repeat(SEG_MAX_CHARS)), 'en'), true, '中文按字计也装得下一整块')
  assert.equal(BOOK_CTX_TOKENS, 4096)
  // 装不下: 不调模型, 直接算这段没译出来
  const e = fakeEngine(['x'])
  assert.equal(await translateSeg(e, seg('word '.repeat(3000)), 'zh-Hans', new AbortController().signal), null)
  assert.deepEqual(e.calls, [])
  assert.equal(fatalModelError(new Error('LOCAL_LLM_CRASHED')), true)
  assert.equal(fatalModelError('模型还没有下载'), true)
  assert.equal(fatalModelError(new Error('LOCAL_LLM_TOO_LONG')), false, '一段太长只是这段的问题')
  assert.equal(fatalModelError(new Error('decode failed')), false)
})

// ---- 排队 ----

const mk = (section, order, key = `k${section}.${order}`) => ({ key, section, order, source: key, chars: 10, slots: [] })
const keysOf = list => list.map(s => s.key)

test('planQueue: 先当前位置往后, 往前的距离乘 3; 跳转后按新位置重排', () => {
  const segs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => mk(0, i))
  const q = planQueue(segs, { section: 0, order: 5 }, 'book', () => false)
  assert.deepEqual(keysOf(q).slice(0, 6), ['k0.5', 'k0.6', 'k0.7', 'k0.8', 'k0.4', 'k0.9'], '往前一段相当于往后三段多一点')
  assert.equal(q.length, 10)
  assert.deepEqual(keysOf(q).slice(-2), ['k0.1', 'k0.0'])
  // 跨分节: 跳到第 2 节第 1 段
  const book = [...[0, 1, 2].map(i => mk(0, i)), ...[0, 1, 2].map(i => mk(1, i)), ...[0, 1, 2].map(i => mk(2, i))]
  assert.deepEqual(keysOf(planQueue(book, { section: 2, order: 1 }, 'book', () => false)).slice(0, 4), ['k2.1', 'k2.2', 'k2.0', 'k1.2'], '跳转后从新位置开始, 不再从旧位置往后排')
  assert.deepEqual(keysOf(planQueue(book, { section: 0, order: 0 }, 'book', () => false)).slice(0, 2), ['k0.0', 'k0.1'])
  // 位置落在两段之间 / 超过末尾
  assert.equal(planQueue(book, { section: 1, order: 99 }, 'book', () => false)[0].key, 'k2.0')
  assert.equal(planQueue(book, { section: 9, order: 0 }, 'book', () => false)[0].key, 'k2.2')
})

test('planQueue: 跟读只排附近, 跳过已译和重复的原文', () => {
  const segs = Array.from({ length: 200 }, (_, i) => mk(0, i))
  const follow = planQueue(segs, { section: 0, order: 100 }, 'follow', () => false)
  assert.equal(follow.filter(s => s.order >= 100).length, FOLLOW_AHEAD)
  assert.ok(follow.every(s => s.order > 100 - FOLLOW_AHEAD / 3 - 1), '往回的段落也在同样代价之内')
  const done = new Set(['k0.101', 'k0.102'])
  assert.deepEqual(keysOf(planQueue(segs, { section: 0, order: 100 }, 'follow', k => done.has(k))).slice(0, 3), ['k0.100', 'k0.103', 'k0.99'])
  const dup = [mk(0, 0, 'same'), mk(0, 1, 'other'), mk(1, 0, 'same')]
  assert.deepEqual(keysOf(planQueue(dup, { section: 0, order: 0 }, 'book', () => false)), ['same', 'other'])
})

// ---- 上下文 ----

test('fitContext: 先装要翻的段落, 再装标题、相关术语、最近的前文, 总量不超预算', () => {
  const seg = (source, title) => ({ key: segKey(source), section: 0, order: 0, source, chars: source.length, slots: [], ...(title ? { title } : {}) })
  const segs = [seg('Elizabeth looked at Darcy across the room. '.repeat(10), 'Chapter III'), seg('Bingley smiled. '.repeat(10)), seg('Jane blushed. '.repeat(500))]
  const glossary = [
    { source: 'Elizabeth', target: '伊丽莎白' }, { source: 'Darcy', target: '达西' }, { source: 'Pemberley', target: '彭伯里' },
    ...Array.from({ length: 30 }, (_, i) => ({ source: `room`, target: `房间${i}` })),
  ]
  const before = ['First paragraph.', 'Second paragraph.', 'Third paragraph, the nearest.']
  const ctx = fitContext(1800, before, glossary, segs)
  assert.deepEqual(ctx.segs.map(s => s.source), [segs[0].source, segs[1].source], '第三段装不下, 留给下一批')
  assert.equal(ctx.title, 'Chapter III')
  assert.ok(ctx.glossary.length <= GLOSSARY_MAX)
  assert.ok(!ctx.glossary.some(g => g.source === 'Pemberley'), '原文里没有的术语不带')
  assert.deepEqual(ctx.before, before.slice(-CONTEXT_BEFORE_MAX), '只带最近两段, 顺序不变')
  const used = ctx.segs.reduce((n, s) => n + estimateTokens(s.source), 0) + ctx.before.reduce((n, p) => n + estimateTokens(p), 0)
    + ctx.glossary.reduce((n, g) => n + estimateTokens(g.source) + estimateTokens(g.target), 0) + estimateTokens(ctx.title)
  assert.ok(used <= 1800, `用了 ${used}`)
  // 一段就超预算: 仍然翻这一段, 不带前文与术语
  const huge = fitContext(100, before, glossary, [segs[2]])
  assert.equal(huge.segs.length, 1)
  assert.deepEqual([huge.before, huge.glossary], [[], []])
  // 中文按字计
  assert.ok(estimateTokens('满纸荒唐言，一把辛酸泪。') >= 10)
})

test('localSegPrompt: 没有术语与背景时与划词翻译相同; 有时用模型卡片的术语 / 背景写法', () => {
  const seg = { key: segKey('<1>Mary</1> said.'), section: 0, order: 0, source: '<1>Mary</1> said.', chars: 10, slots: [pair(1)] }
  assert.equal(localSegPrompt({ before: [], glossary: [], segs: [seg] }, 'zh-Hans'), '把下面的文本翻译成中文，不要额外解释。\n\n<1>Mary</1> said.')
  const terms = localSegPrompt({ before: [], glossary: [{ source: 'Mary', target: '曼丽' }], segs: [seg] }, 'zh-Hans')
  assert.equal(terms, '参考下面的翻译：\nMary 翻译成 曼丽\n\n将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：\n\n<1>Mary</1> said.')
  const full = localSegPrompt({ before: ['Earlier.'], title: 'Chapter I', glossary: [], segs: [seg] }, 'zh-Hans')
  assert.match(full, /^【背景信息】\nChapter I\nEarlier\.\n\n请结合背景信息.*\n\n【待翻译文本】\n<1>Mary<\/1> said\.$/s)
  const zhSrc = { ...seg, source: '寶玉笑道。' }
  assert.match(localSegPrompt({ before: [], glossary: [{ source: '寶玉', target: 'Bao-yu' }], segs: [zhSrc] }, 'en'), /寶玉 翻译成 Bao-yu[\s\S]*翻译为英语/)
  assert.match(localSegPrompt({ before: [], glossary: [{ source: 'Paris', target: 'Parigi' }], segs: [{ ...seg, source: 'Paris.' }] }, 'fr'), /^Reference the following translations:\nParis translates to Parigi[\s\S]*into French/)
  assert.throws(() => localSegPrompt({ before: [], glossary: [], segs: [seg, seg] }, 'zh-Hans'))
})

// ---- 旧双语缓存 ----

test('migrateBilingualEntries: 没有格式的段落按旧键沿用, 有格式的退化', () => {
  const plain = { key: segKey('Call me Ishmael.'), section: 0, order: 0, source: 'Call me Ishmael.', chars: 16, slots: [] }
  const tagged = { key: segKey('Call <1>me</1> Ishmael.'), section: 0, order: 1, source: 'Call <1>me</1> Ishmael.', chars: 16, slots: [pair(1)] }
  const miss = { key: segKey('Unseen.'), section: 0, order: 2, source: 'Unseen.', chars: 7, slots: [] }
  const old = new Map([[entryKey('Call me Ishmael.', 'zh-Hans'), '叫我以实玛利。']])
  const got = migrateBilingualEntries([plain, tagged, miss], 'zh-Hans', old, ENGINE, 9)
  assert.deepEqual(got.get(plain.key), { text: '叫我以实玛利。', engine: ENGINE, quality: 'exact', at: 9 })
  assert.deepEqual(got.get(tagged.key), { text: '叫我以实玛利。', engine: ENGINE, quality: 'degraded', at: 9 })
  assert.equal(got.has(miss.key), false)
  assert.equal(migrateBilingualEntries([plain], 'ja', old, ENGINE, 9).size, 0, '语言不同不沿用')
})

// ---- 阅读页: 选模型 / 目标语言 / 重试 / 整本进度与接着翻 ----

test('translateOffer: Hy-MT3 能用就保留格式; 只有 Hy-MT2 时出纯文字, 带得动 Hy-MT3 才给下载; 闪退给「再试一次」; 一个都用不了时不显示', () => {
  const m = (id, over = {}) => ({ id, installed: true, supported: true, crashed: false, ...over })
  const none = id => m(id, { installed: false, supported: false })
  assert.deepEqual(translateOffer(m('mt3'), m('mt2'), undefined), { kind: 'ready', model: m('mt3'), formatting: true, upgrade: null })
  assert.deepEqual(translateOffer(m('mt3', { installed: false }), m('mt2'), undefined), { kind: 'ready', model: m('mt2'), formatting: false, upgrade: 'download' })
  // 4GB 手机 / 8GB 以下的电脑: 带不动 Hy-MT3, 不说「下载新版模型可保留」
  assert.deepEqual(translateOffer(none('mt3'), none('mt2'), m('lite')), { kind: 'ready', model: m('lite'), formatting: false, upgrade: null })
  assert.deepEqual(translateOffer(m('mt3', { crashed: true }), m('mt2'), undefined), { kind: 'ready', model: m('mt2'), formatting: false, upgrade: 'crashed' }, 'Hy-MT3 闪退停用时退到 Hy-MT2, 并给再试一次')
  assert.deepEqual(translateOffer(m('mt3', { crashed: true }), m('mt2', { installed: false }), undefined), { kind: 'crashed', model: m('mt3', { crashed: true }) }, '唯一下载了的模型闪退: 不再说「先下载」')
  assert.equal(translateOffer(none('mt3'), m('mt2', { crashed: true }), m('lite')).model.id, 'lite', '标准档闪退、轻量档能用: 用轻量档')
  assert.deepEqual(translateOffer(m('mt3', { installed: false }), m('mt2', { installed: false }), undefined), { kind: 'download' })
  assert.deepEqual(translateOffer(none('mt3'), none('mt2'), none('lite')), { kind: 'hidden' }, '设备带不动任何翻译模型: 不显示翻译')
  assert.deepEqual(translateOffer(undefined, undefined, undefined), { kind: 'hidden' }, '这个版本没有引擎')
})

test('书本来是什么语言 (看取样): 已是目标语言的书整本不翻; 中文不分简繁; 看不准时不拦', () => {
  const samples = {
    en: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families.',
    fr: 'Longtemps, je me suis couché de bonne heure. Parfois, à peine ma bougie éteinte, mes yeux se fermaient si vite que je n’avais pas le temps de me dire : « Je m’endors. » Et, une demi-heure après, la pensée qu’il était temps de chercher le sommeil m’éveillait ; je voulais poser le volume que je croyais avoir encore dans les mains.',
    de: 'Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte, fand er sich in seinem Bett zu einem ungeheueren Ungeziefer verwandelt. Er lag auf seinem panzerartig harten Rücken und sah, wenn er den Kopf ein wenig hob, seinen gewölbten, braunen Bauch, auf dessen Höhe sich die Bettdecke kaum noch erhalten konnte.',
    es: 'En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo de los de lanza en astillero, adarga antigua, rocín flaco y galgo corredor. Una olla de algo más vaca que carnero, salpicón las más noches, duelos y quebrantos los sábados, lantejas los viernes.',
    'zh-Hans': '满纸荒唐言，一把辛酸泪。都云作者痴，谁解其中味？此开卷第一回也。作者自云：因曾历过一番梦幻之后，故将真事隐去，而借通灵之说，撰此石头记一书也。',
    ja: '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。',
    ko: '나는 고양이로소이다. 이름은 아직 없다. 어디서 태어났는지 도무지 짐작이 가지 않는다. 어쨌든 어두컴컴하고 축축한 곳에서 야옹야옹 울고 있던 것만은 기억한다.',
    ru: 'Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему. Всё смешалось в доме Облонских. Жена узнала, что муж был в связи с бывшею в их доме француженкою-гувернанткой.',
  }
  for (const [lang, text] of Object.entries(samples)) assert.equal(textLanguage(text), lang, lang)
  assert.equal(textLanguage('滿紙荒唐言，一把辛酸淚。都云作者癡，誰解其中味？此開卷第一回也。作者自云：因曾歷過一番夢幻之後。'), 'zh-Hans', '繁体也算中文')
  assert.equal(textLanguage('Chapter 1'), null, '太短看不准')
  assert.equal(textLanguage(`${samples.en} ${samples['zh-Hans']} ${samples.ru}`), null, '几种语言混着')
  assert.equal(sameLanguage('zh-Hans', 'zh-Hant'), true, '中文书译成繁体: 交给简繁转换')
  assert.equal(sameLanguage('ja', 'ja'), true)
  assert.equal(sameLanguage('en', 'zh-Hans'), false)
  assert.equal(sameLanguage(null, 'en'), false, '看不出时不拦')
})

test('目标语言与要不要翻: 自动时英文书译中文、中文书译英文; 已是目标语言的段落不翻', () => {
  assert.equal(bookTarget('auto', 'zh', 'It is a truth universally acknowledged.'), 'zh-Hans')
  assert.equal(bookTarget('auto', 'zh', '满纸荒唐言，一把辛酸泪。'), 'en')
  assert.equal(bookTarget('ja', 'zh', 'Anything.'), 'ja')
  const seg = source => ({ source })
  assert.equal(segNeedsTranslation(seg('“<1>You</1> want to tell me,” said Mr. Bennet.'), 'zh-Hans', 'zh'), true)
  assert.equal(segNeedsTranslation(seg('他说：<1>好</1>。'), 'zh-Hans', 'zh'), false)
  assert.equal(segNeedsTranslation(seg('{1} 12 {2}'), 'zh-Hans', 'zh'), false, '只有占位符和数字')
  assert.equal(segNeedsTranslation(seg('The quick brown fox jumps over the lazy dog and the cat.'), 'en', 'zh'), false)
})

test('strictPrompt: 在原文前加一行提醒, 列出原文里的标记; 没有标记时不变', () => {
  const source = '<1>You</1> want{2}.'
  const p = `把下面的文本翻译成中文，不要额外解释。\n\n${source}`
  assert.equal(strictPrompt(p, { source }, 'zh-Hans'), `把下面的文本翻译成中文，不要额外解释。\n注意：原文中的标记 <1> </1> {2} 必须全部原样出现在译文中，每个只出现一次；成对的标记包住对应的译文。\n\n${source}`)
  assert.match(strictPrompt(`Translate the following segment into French, without additional explanation.\n\n${source}`, { source }, 'fr'), /^Translate[^\n]*\nNote: every marker <1> <\/1> \{2\}[^\n]*\n\n<1>You/)
  assert.equal(strictPrompt('x\n\nplain', { source: 'plain' }, 'zh-Hans'), 'x\n\nplain')
})

/** 假引擎: 依次回 outputs 里的输出, 记下每次是否带提醒 */
function fakeEngine(outputs, formatting = true) {
  const calls = []
  return {
    calls,
    id: ENGINE, maxBatch: 1, contextTokens: 4096, formatting,
    async translate(req, signal) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError')
      const seg = req.context.segs[0]
      const prompt = localSegPrompt(req.context, req.target)
      calls.push(req.strict === true)
      return new Map([[seg.key, { raw: outputs[calls.length - 1] ?? '', prompt }]])
    },
  }
}

test('translateSeg: 精确就收; 占位符不全带提醒再试一次; 再试也不全时取第一份的退化; 两次都不能用为 null', async () => {
  const seg = { key: segKey('<1>You</1> want{2}.'), section: 0, order: 0, source: '<1>You</1> want{2}.', chars: 9, slots: [pair(1), atom(2)] }
  const sig = new AbortController().signal
  const now = () => 7
  let e = fakeEngine(['<1>你</1>想要{2}。'])
  assert.deepEqual(await translateSeg(e, seg, 'zh-Hans', sig, now), { text: '<1>你</1>想要{2}。', engine: ENGINE, quality: 'exact', at: 7 })
  assert.deepEqual(e.calls, [false])
  e = fakeEngine(['你想要。', '<1>你</1>想要{2}。'])
  assert.equal((await translateSeg(e, seg, 'zh-Hans', sig, now)).quality, 'exact')
  assert.deepEqual(e.calls, [false, true], '第二次带提醒')
  e = fakeEngine(['你想要{2}。', '<1>你想要。'])
  assert.deepEqual(await translateSeg(e, seg, 'zh-Hans', sig, now), { text: '你想要{2}。', engine: ENGINE, quality: 'degraded', at: 7 })
  e = fakeEngine(['', '把下面的文本翻译成中文，不要额外解释。'])
  assert.equal(await translateSeg(e, seg, 'zh-Hans', sig, now), null)
  e = fakeEngine(['', '你想要。'])
  assert.equal((await translateSeg(e, seg, 'zh-Hans', sig, now)).quality, 'degraded', '第一次不能用时取第二次')
  // 保不住格式的引擎: 退化是预期结果, 不重试
  e = fakeEngine(['你想要。'], false)
  assert.deepEqual(await translateSeg(e, seg, 'zh-Hans', sig, now), { text: '你想要。{2}', engine: ENGINE, quality: 'degraded', at: 7 })
  assert.deepEqual(e.calls, [false])
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(translateSeg(fakeEngine(['x']), seg, 'zh-Hans', stop.signal), { name: 'AbortError' })
})

test('整本进度只从译文库推出来: 重复的段只算一次; 接着翻时跳过已译的, 从当前位置往后排', () => {
  const segs = [mk(0, 0, 'a'), mk(0, 1, 'b'), mk(1, 0, 'c'), mk(1, 1, 'a'), mk(2, 0, 'd')]
  const stored = new Set(['a', 'c'])
  const failed = new Set(['d'])
  assert.deepEqual(runProgress(segs, k => stored.has(k), k => failed.has(k)), { total: 4, done: 2, failed: 1, remainingChars: 10 })
  // 关掉再打开: 失败记录不留 (只在这次打开里), 进度照样从库里推出, 没翻的从阅读位置往后排
  const reopened = planQueue(segs, { section: 1, order: 1 }, 'book', k => stored.has(k))
  assert.deepEqual(keysOf(reopened), ['d', 'b'])
  assert.deepEqual(runProgress(segs, () => true, () => false), { total: 4, done: 4, failed: 0, remainingChars: 0 })
})

test('按书记的显示方式与语言: 新书为关; 坏字段丢掉, 没有语言就没有整本记录; 旧的整本记录取升级时的全局显示方式', () => {
  const recs = parseBookRecords({
    old: { lang: 'zh-Hans', status: 'running', at: 1 }, // 以前只存整本状态
    cur: { view: 'translation', lang: 'ja', run: 'paused', at: 2 },
    chapter: { view: 'bilingual', lang: 'zh-Hans', run: 'running', runScope: { kind: 'chapter', key: 'text.xhtml#two' }, at: 7 },
    invalidChapter: { view: 'bilingual', lang: 'zh-Hans', run: 'running', runScope: { kind: 'chapter', key: 2 }, at: 8 },
    badLang: { view: 'bilingual', lang: 'xx', run: 'running', at: 3 },
    badView: { view: 'side-by-side', lang: 'en', at: 4 },
    badRun: { view: 'off', lang: 'en', run: 'gone', at: '5' },
    empty: { view: 'off', at: 6 },
    junk: null,
  }, 'bilingual')
  assert.deepEqual(recs, {
    old: { view: 'bilingual', lang: 'zh-Hans', run: 'running', at: 1 },
    cur: { view: 'translation', lang: 'ja', run: 'paused', at: 2 },
    chapter: { view: 'bilingual', lang: 'zh-Hans', run: 'running', runScope: { kind: 'chapter', key: 'text.xhtml#two' }, at: 7 },
    invalidChapter: { view: 'bilingual', lang: 'zh-Hans', run: 'running', at: 8 },
    badLang: { view: 'bilingual', at: 3 },
    badView: { view: 'off', lang: 'en', at: 4 },
    badRun: { view: 'off', lang: 'en', at: 0 },
  })
  assert.equal(parseBookRecords({ old: { lang: 'en', status: 'done', at: 1 } }).old.view, 'off', '没有旧的全局值: 从关开始')
  assert.deepEqual(parseBookRecords(JSON.parse(JSON.stringify(recs)), 'translation'), recs, '迁移写回后再读不变 (不再套用全局值)')
  assert.deepEqual(parseBookRecords(null), {})
  assert.deepEqual(parseBookRecords([1]), {})
})

test('改一本书的记录: 显示方式、语言、整本状态各改各的; 删译文只清整本进度; 回到默认时删掉这一条', () => {
  let r = updateBookRecord(undefined, { view: 'bilingual' }, 1)
  assert.deepEqual(r, { view: 'bilingual', at: 1 })
  r = updateBookRecord(updateBookRecord(r, { lang: 'zh-Hans' }, 2), { run: 'running' }, 3)
  assert.deepEqual(r, { view: 'bilingual', lang: 'zh-Hans', run: 'running', at: 3 })
  assert.deepEqual(updateBookRecord(r, { run: undefined }, 4), { view: 'bilingual', lang: 'zh-Hans', at: 4 }, '删了这本书的译文: 显示方式与「译成」照旧')
  assert.deepEqual(updateBookRecord(r, { lang: 'ja', run: undefined }, 5), { view: 'bilingual', lang: 'ja', at: 5 }, '换语言: 旧语言的整本记录作废')
  assert.equal(updateBookRecord({ view: 'bilingual', at: 1 }, { view: 'off' }, 6), null, '关掉、没翻过: 不留记录')
  assert.deepEqual(updateBookRecord({ view: 'bilingual', lang: 'en', at: 1 }, { view: 'off' }, 6), { view: 'off', lang: 'en', at: 6 }, '翻过的书关掉后仍记得译成什么')
})

test('升级: 原来全局的显示方式只交给当时在整本翻译的书, 设置里不再存; 其他书从关开始', async () => {
  const { useSettings } = await import('../src/stores/settings.ts')
  const { createPinia } = await import('pinia')
  const previous = globalThis.localStorage
  const stored = new Map()
  globalThis.localStorage = { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: k => stored.delete(k) }
  try {
    for (const [legacy, view] of [[{ bookTranslate: 'translation' }, 'translation'], [{ bilingual: true }, 'bilingual'], [{ bookTranslate: 'off' }, 'off'], [{}, 'off']]) {
      stored.clear()
      stored.set('lightread-settings', JSON.stringify({ version: 18, ...legacy }))
      stored.set(BOOK_RECORDS_KEY, JSON.stringify({ a: { lang: 'en', status: 'paused', at: 1 } }))
      const settings = useSettings(createPinia())
      assert.equal('bookTranslate' in settings.$state || 'bilingual' in settings.$state, false, '设置里不再有全局显示方式')
      assert.equal(parseBookRecords(JSON.parse(stored.get(BOOK_RECORDS_KEY))).a.view, view, JSON.stringify(legacy))
    }
  } finally {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
})

test('换上 Hy-MT3 后, Hy-MT2 留下的丢了格式的译文要重翻; 原文没格式的、Hy-MT3 自己退化的不重翻', () => {
  const mt2 = engineId('local', 'hy-mt2-1.8b-q4', 1)
  const lite = engineId('local', 'hy-mt2-1.8b-stq1', 1)
  const legacy = engineId('local', 'hy-mt2-1.8b-q4', 0) // 迁来的旧双语缓存
  const made = (engine, quality) => ({ text: 'x', engine, quality, at: 1 })
  assert.deepEqual([ENGINE, mt2, lite, legacy, engineId('api', 'some-model', 1)].map(engineKeepsFormatting), [true, false, false, false, true])
  assert.equal(translationDone(made(mt2, 'degraded'), true), false, '原文有格式、Hy-MT2 丢了: 重翻')
  assert.equal(translationDone(made(legacy, 'degraded'), true), false)
  assert.equal(translationDone(made(lite, 'degraded'), true), false)
  assert.equal(translationDone(made(mt2, 'exact'), true), true, '原文没有格式: 纯文字就是全部')
  assert.equal(translationDone(made(ENGINE, 'degraded'), true), true, 'Hy-MT3 也只能退化的不反复重翻')
  assert.equal(translationDone(made(mt2, 'degraded'), false), true, '现在只有 Hy-MT2: 照旧算译好')
  assert.equal(translationDone(undefined, true), false)
  // 整本进度与排队跟着这条规则: 退化的旧译文算没译完, 排进队里
  const segs = [mk(0, 0, 'a'), mk(0, 1, 'b'), mk(0, 2, 'c')]
  const stored = new Map([['a', made(mt2, 'degraded')], ['b', made(mt2, 'exact')], ['c', made(ENGINE, 'degraded')]])
  const done = k => translationDone(stored.get(k), true)
  assert.deepEqual(runProgress(segs, done, () => false), { total: 3, done: 2, failed: 0, remainingChars: 10 })
  assert.deepEqual(keysOf(planQueue(segs, { section: 0, order: 0 }, 'book', done)), ['a'])
})

test('接上记下的整本: 在翻的 (模型能用) 打开就接着翻; 暂停 / 译完的显示关着时等面板; 没有模型时等模型, 不算在翻', () => {
  // 打开书时要不要马上统计 (切分整本、读出全部译文)
  assert.equal(restoreOnOpen('running', true, false), true, '在翻的: 显示关着也接着翻')
  assert.equal(restoreOnOpen('running', false, false), false, '模型用不了: 打开书时不统计')
  assert.equal(restoreOnOpen('paused', true, false), false, '暂停的: 显示关着时打开书不统计')
  assert.equal(restoreOnOpen('done', true, false), false, '译完的: 同上')
  assert.equal(restoreOnOpen('done', false, true), true, '显示着译文: 统计')
  assert.equal(restoreOnOpen(undefined, true, true), false)
  // 统计完的状态
  const left = (done, total) => ({ done, total })
  assert.deepEqual(restoredRun('running', left(3, 10), true, false), { status: 'running', reason: null })
  assert.deepEqual(restoredRun('running', left(3, 10), false, true), { status: 'paused', reason: 'model' }, '模型删了 / 闪退停用: 等模型, 不能一直算在翻')
  assert.deepEqual(restoredRun('paused', left(3, 10), true, true), { status: 'paused', reason: 'user' })
  assert.deepEqual(restoredRun('paused', left(10, 10), true, true), { status: 'done', reason: null }, '暂停期间跟读把剩下的都译完了')
  assert.deepEqual(restoredRun('done', left(9, 10), true, true), { status: 'running', reason: null }, '换了模型后有要重翻的, 显示着译文: 接着翻')
  assert.deepEqual(restoredRun('done', left(9, 10), true, false), { status: 'paused', reason: 'user' }, '显示关着: 不在后台自己翻, 等读者点继续')
  assert.deepEqual(restoredRun('done', left(0, 0), true, true), { status: 'done', reason: null }, '没有要翻的文字')
  // 在翻 = 安卓保活 + 离开时提示「下次接着翻」; 暂停 (含等模型)、译完都不算
  assert.deepEqual(['running', 'preparing', 'paused', 'done', undefined].map(runActive), [true, true, false, false, false])
})

test('整本剩余时间按最近的实测速度估, 少于 3 段不估', () => {
  assert.equal(etaSeconds(1000, [{ chars: 100, ms: 1000 }, { chars: 100, ms: 1000 }]), null)
  assert.equal(etaSeconds(1000, [{ chars: 100, ms: 1000 }, { chars: 100, ms: 1000 }, { chars: 100, ms: 1000 }]), 10)
  const slowThenFast = [...Array(30).fill({ chars: 10, ms: 10000 }), ...Array(20).fill({ chars: 100, ms: 1000 })]
  assert.equal(etaSeconds(1000, slowThenFast), 10, '只看最近 20 段')
})

test('当前章节范围: 目录跨分节时只包含当前章, 同一分节的下一章从边界处切开', () => {
  const boundaries = [
    { href: 'text.xhtml#one', index: 0, label: 'One' },
    { href: 'text.xhtml#two', index: 0, label: 'Two' },
    { href: 'chapter-3.xhtml', index: 1, label: 'Three' },
  ]
  assert.deepEqual(resolveChapterScope('text.xhtml#two', 0, boundaries, 3), {
    key: 'text.xhtml#two', label: 'Two', first: 0, last: 0,
    start: boundaries[1], end: boundaries[2],
  })
  assert.deepEqual(resolveChapterScope('chapter-3.xhtml', 1, boundaries, 3), {
    key: 'chapter-3.xhtml', label: 'Three', first: 1, last: 2,
    start: boundaries[2],
  })
  assert.deepEqual(resolveChapterScope(undefined, 2, [], 3), { key: 'section:2', label: '', first: 2, last: 2 })
  // Kindle contents entries point into a section without a '#': the tail before the next chapter still belongs to this one
  for (const [one, two] of [['filepos:0000000100', 'filepos:0000009000'], ['kindle:pos:fid:0001:off:0000000000', 'kindle:pos:fid:0003:off:0000000040']]) {
    const kindle = [{ href: one, index: 0, label: 'One' }, { href: two, index: 2, label: 'Two' }]
    assert.equal(resolveChapterScope(one, 0, kindle, 4)?.last, 2)
    assert.equal(resolveChapterScope(one, 2, kindle, 4)?.key, one)
  }
})

test('电源: 拿不到电池信息或在充电时不停; 电量低于 20% 停; 只在充电时则没充电就停', () => {
  assert.equal(powerPause(null, true), null)
  assert.equal(powerPause({ charging: true, level: 0.05 }, true), null)
  assert.equal(powerPause({ charging: false, level: LOW_BATTERY - 0.01 }, false), 'battery')
  assert.equal(powerPause({ charging: false, level: 0.9 }, false), null)
  assert.equal(powerPause({ charging: false, level: 0.9 }, true), 'charging')
})

// ---- 译文库契约 ----

const PACK = `${'b'.repeat(64)}|zh-Hans`
const OTHER = `${'b'.repeat(64)}|ja`
const tr = (text, quality = 'exact') => ({ text, engine: ENGINE, quality, at: 1 })

/** 存储契约: 假实现与 Dexie 实现跑同一份 (在浏览器里时整段源码传进页面) */
async function storageContract(store, eq) {
  await store.putTranslations(PACK, new Map([['v1:a', tr('<1>你</1>好')], ['v1:b', tr('世界', 'degraded')]]))
  await store.putTranslations(OTHER, new Map([['v1:a', tr('こんにちは')]]))
  const got = await store.getTranslations(PACK, ['v1:a', 'v1:b', 'v1:none'])
  eq([...got.keys()].sort(), ['v1:a', 'v1:b'], 'get 只返回有的')
  eq(got.get('v1:b'), tr('世界', 'degraded'), '字段原样')
  await store.putTranslations(PACK, new Map([['v1:b', tr('世界！')]]))
  eq((await store.getTranslations(PACK, ['v1:b'])).get('v1:b'), tr('世界！'), '覆盖')
  eq((await store.getTranslations(PACK, [])).size, 0, '空查询')
  await store.putTranslations(PACK, new Map())
  const stats = await store.translationPackStats(PACK)
  eq(stats.count, 2, '按包计数')
  eq(stats.bytes > 0, true, '有体积')
  await store.deleteTranslationPack(PACK)
  eq((await store.translationPackStats(PACK)).count, 0, '删包')
  eq((await store.getTranslations(OTHER, ['v1:a'])).get('v1:a')?.text, 'こんにちは', '删一个包不影响别的包')
  await store.deleteTranslationPack(OTHER)
  // 合计与全部删除 (设置 → 数据)
  await store.putTranslations(PACK, new Map([['v1:a', tr('甲')]]))
  await store.putTranslations(OTHER, new Map([['v1:a', tr('乙')], ['v1:b', tr('丙', 'degraded')]]))
  const all = await store.translationTotalStats()
  eq(all.count, 3, '合计所有包')
  eq(all.bytes, (await store.translationPackStats(PACK)).bytes + (await store.translationPackStats(OTHER)).bytes, '合计体积与各包之和一致')
  await store.deleteAllTranslations()
  eq((await store.translationTotalStats()).count, 0, '全部删除')
  eq((await store.getTranslations(OTHER, ['v1:a'])).size, 0, '全部删除后哪个包都没有')
  return 'ok'
}

class FakeStore {
  rows = new Map()
  async getTranslations(pack, keys) { return new Map(keys.filter(k => this.rows.has(`${pack}\0${k}`)).map(k => [k, { ...this.rows.get(`${pack}\0${k}`) }])) }
  async putTranslations(pack, entries) { for (const [k, e] of entries) this.rows.set(`${pack}\0${k}`, { ...e }) }
  async translationPackStats(pack) {
    const rows = [...this.rows].filter(([k]) => k.startsWith(`${pack}\0`))
    return { count: rows.length, bytes: rows.reduce((n, [, e]) => n + Buffer.byteLength(e.text) + 16, 0) }
  }
  async deleteTranslationPack(pack) { for (const k of [...this.rows.keys()]) if (k.startsWith(`${pack}\0`)) this.rows.delete(k) }
  async translationTotalStats() { return { count: this.rows.size, bytes: [...this.rows.values()].reduce((n, e) => n + Buffer.byteLength(e.text) + 16, 0) } }
  async deleteAllTranslations() { this.rows.clear() }
}

test('译文库契约: 假实现', async () => {
  assert.equal(await storageContract(new FakeStore(), (a, b, m) => assert.deepEqual(a, b, m)), 'ok')
})

// ---- 真实 DOM (Chromium) ----

let browser
let page
before(async () => {
  const bundle = await build({
    stdin: {
      contents: `export * from './src/services/bookTranslateDom.ts'
        export { convertDocument, originalText } from './src/services/zhConvert.ts'
        export { DexieTranslationStore } from './src/storage/translationsDexie.ts'`,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true, format: 'iife', globalName: 'BT', write: false, external: ['opencc-js/*'], logLevel: 'silent',
  })
  // 删译文要走真实的书库存储 (网页版 IndexedDB) 与同步层记下的指纹
  const store = await build({
    stdin: {
      contents: `export { bookTranslationStats, clearBookTranslations, clearAllTranslations, savedTranslationStats } from './src/services/bookTranslate.ts'
        export { getStorage } from './src/storage/index.ts'
        export { createDexieSyncStore } from './src/services/sync/baseline.ts'`,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true, format: 'iife', globalName: 'BTS', write: false, external: ['opencc-js/*'], logLevel: 'silent',
    // vite.config.ts 里的构建期常量
    define: { __APP_PLATFORM__: '"web"', __APP_VERSION__: '"0.0.0"', __APP_ARCH__: '""', __E2E_DRIVER__: '""' },
  })
  browser = await chromium.launch()
  page = await browser.newPage()
  // IndexedDB 要真实的源 (about:blank 不行); localhost 是安全上下文, 书库存储要用 crypto.randomUUID
  await page.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' }))
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.addScriptTag({ content: store.outputFiles[0].text })
  await page.evaluate(src => { window.storageContract = eval(`(${src})`) }, storageContract.toString()
    .replace(/\bPACK\b/g, JSON.stringify(PACK)).replace(/\bOTHER\b/g, JSON.stringify(OTHER))
    .replace(/\btr\(/g, `((text, quality = 'exact') => ({ text, engine: ${JSON.stringify(ENGINE)}, quality, at: 1 }))(`))
})
after(async () => { await browser?.close() })

const XHTML = body => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`

/** 在页面里解析 XHTML (与 foliate 一样按 XML 解析), 对每段: 原文、占位符、拿原文当译文渲染回来的 HTML */
function roundTrip(body) {
  return page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml')
    const strip = s => s.replace(/ xmlns(:\w+)?="[^"]*"/g, '')
    return BT.segmentSection(doc, 3).map(({ seg, el }) => {
      const box = doc.createElement('div')
      box.appendChild(BT.renderTranslation(seg, seg.source, el))
      return { source: seg.source, slots: seg.slots, section: seg.section, order: seg.order, title: seg.title ?? null, rendered: strip(box.innerHTML) }
    })
  }, XHTML(body))
}

test('段落 → 原文 → 渲染回原样的节点 (强调、链接、注释号、图片、诗行、注音、嵌套)', async () => {
  const segs = await roundTrip(`
    <h2 id="c1">Chapter <i>One</i></h2>
    <p id="p1">“<em>You</em> want to tell me,” said <a href="#x" class="name">Mr. <b>Bennet</b></a>.</p>
    <p>A note<a href="notes.xhtml#n1" id="r1" epub:type="noteref">1</a> and a picture <img src="a.png" alt="flower" id="img1"/> here.</p>
    <p>Line one,<br/>
       line two;<br/>line three.</p>
    <p><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby>字の<span class="red">赤</span>と<span>無印</span>。</p>
    <p><abbr>Mr.</abbr> Collins wrote <code>x &lt; 1</code> and {1} literally.<span data-lr-inert="" class="lr-bilingual">旧译文</span></p>
    <p><a id="page12"></a>An empty anchor before text.</p>
    <p>   </p>
    <table><tr><td><p>Inside a table.</p></td></tr></table>`)
  assert.deepEqual(segs.map(s => s.source), [
    'Chapter <1>One</1>',
    '“<1>You</1> want to tell me,” said <2>Mr. <3>Bennet</3></2>.',
    'A note{1} and a picture {2} here.',
    'Line one,{1} line two;{2}line three.',
    '漢字の<1>赤</1>と無印。',
    'Mr. Collins wrote {1} and {⁠1} literally.',
    'An empty anchor before text.',
  ])
  assert.deepEqual(segs[1].slots, [pair(1, 'em'), pair(2, 'a'), pair(3, 'b')])
  assert.deepEqual(segs[2].slots, [atom(1, 'a'), atom(2, 'img')])
  assert.deepEqual(segs[3].slots, [brk(1), brk(2)])
  assert.deepEqual(segs[5].slots, [atom(1, 'code')], '原文里像占位符的文字不算占位符')
  assert.deepEqual(segs.map(s => [s.section, s.order, s.title]), [[3, 0, 'Chapter One'], [3, 1, 'Chapter One'], [3, 2, 'Chapter One'], [3, 3, 'Chapter One'], [3, 4, 'Chapter One'], [3, 5, 'Chapter One'], [3, 6, 'Chapter One']])
  assert.deepEqual(segs.map(s => s.rendered), [
    'Chapter <i>One</i>',
    '“<em>You</em> want to tell me,” said <a href="#x" class="name">Mr. <b>Bennet</b></a>.',
    'A note<a href="notes.xhtml#n1" epub:type="noteref">1</a> and a picture <img src="a.png" alt="flower" /> here.',
    'Line one,<br /> line two;<br />line three.',
    '漢字の<span class="red">赤</span>と無印。',
    'Mr. Collins wrote <code>x &lt; 1</code> and {1} literally.',
    'An empty anchor before text.',
  ], '克隆去掉 id; 注音只留本字; 无样式的 span / abbr 只留文字; 双语译文与空锚点不进原文')
})

test('渲染: 译文换了语序也套回原元素; 未知编号忽略; 退化译文只留原样保留的元素', async () => {
  const out = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml')
    const [{ seg, el }] = BT.segmentSection(doc, 0)
    const html = text => {
      const box = doc.createElement('div')
      box.appendChild(BT.renderTranslation(seg, text, el))
      return box.innerHTML.replace(/ xmlns(:\w+)?="[^"]*"/g, '')
    }
    return {
      source: seg.source,
      reordered: html('{4}<2>班纳特<3>先生</3></2>说：“<1>你</1>想告诉我。”'),
      misused: html('{3}<2>班纳特</2><4>你</4>'),
      unknown: html('<9>多余</9>{8}文字</2>'),
      degraded: html('班纳特先生说你想告诉我。{4}'),
    }
  }, XHTML('<p>“<em>You</em> want,” said <a href="#b"><abbr>Mr.</abbr> <strong>Bennet</strong></a>.<a href="#n" epub:type="noteref" id="r">2</a></p>'))
  assert.equal(out.source, '“<1>You</1> want,” said <2>Mr. <3>Bennet</3></2>.{4}')
  assert.equal(out.reordered, '<a href="#n" epub:type="noteref">2</a><a href="#b">班纳特<strong>先生</strong></a>说：“<em>你</em>想告诉我。”')
  assert.equal(out.misused, '<a href="#b">班纳特</a>你', '成对的当单个用、单个的当成对用: 忽略该占位符, 文字保留')
  assert.equal(out.unknown, '多余文字')
  assert.equal(out.degraded, '班纳特先生说你想告诉我。<a href="#n" epub:type="noteref">2</a>')
})

test('缓存键稳定: 简繁转换前后、重新排版 (重新解析 / 缩进不同)、改字号、加上双语译文后都不变', async () => {
  const keys = await page.evaluate(xml => {
    const parse = s => new DOMParser().parseFromString(s, 'application/xhtml+xml')
    const keysOf = (doc, textOf) => BT.segmentSection(doc, 0, textOf).map(x => x.seg.key)
    const doc = parse(xml)
    const base = keysOf(doc, BT.originalText)
    // 繁→简 (等长替换, 与 OpenCC 一样只改文本节点)
    const t2s = { 這: '这', 個: '个', 說: '说', 寶: '宝', 玉: '玉', 聽: '听' }
    BT.convertDocument(doc, 't2s', s => s.replace(/./g, c => t2s[c] ?? c))
    const converted = doc.body.textContent.includes('这个')
    const afterZh = keysOf(doc, BT.originalText)
    const naive = keysOf(doc)
    // 改字号 / 字体: 只动样式
    doc.body.setAttribute('style', 'font-size: 140%; font-family: serif')
    for (const p of doc.querySelectorAll('p')) p.setAttribute('style', 'line-height: 2')
    const afterFont = keysOf(doc, BT.originalText)
    // 双语译文挂在段末
    for (const p of doc.querySelectorAll('p')) {
      const span = doc.createElementNS('http://www.w3.org/1999/xhtml', 'span')
      span.setAttribute('data-lr-inert', '')
      span.textContent = 'translation'
      p.appendChild(span)
    }
    const afterBilingual = keysOf(doc, BT.originalText)
    // 重新排版: 分节重新加载, 源文件缩进换行不同
    const relaid = keysOf(parse(xml.replace(/<p>/g, '<p>\n      ').replace(/，/g, '，\n    ')), BT.originalText)
    return { base, converted, afterZh, naive, afterFont, afterBilingual, relaid }
  }, XHTML('<p>這個寶玉說：<em>聽</em>見了。</p><p>Plain English paragraph, with a <i>word</i>.</p>'))
  assert.equal(keys.converted, true, '确实转换了')
  assert.equal(keys.base.length, 2)
  assert.deepEqual(keys.afterZh, keys.base)
  assert.notDeepEqual(keys.naive, keys.base, '不取原文时键会变 (所以要传 originalText)')
  assert.deepEqual(keys.afterFont, keys.base)
  assert.deepEqual(keys.afterBilingual, keys.base)
  assert.deepEqual(keys.relaid, keys.base)
})

test('超长段落拆块: 几块共用一个元素, 各自的键与占位符; 译文接起来渲染一次', async () => {
  const out = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml')
    const list = BT.segmentSection(doc, 0)
    const box = doc.createElement('div')
    box.appendChild(BT.renderTranslation({ slots: list.flatMap(x => x.seg.slots) }, list.map(x => x.seg.source).join(''), list[0].el))
    return { n: list.length, sameEl: list.every(x => x.el === list[0].el), parts: list.map(x => x.seg.part), keys: new Set(list.map(x => x.seg.key)).size, slots: list.map(x => x.seg.slots.map(s => s.id)), html: box.innerHTML.replace(/ xmlns(:\w+)?="[^"]*"/g, '') }
  }, XHTML(`<p>${'寶玉听了，帶著奶娘小廝們，一溜煙就出園來。'.repeat(30)}<em>方轉過彎</em>，頂頭賈政引眾客來了。${'寶玉听了，帶著奶娘小廝們，一溜煙就出園來。'.repeat(30)}<a href="#n" epub:type="noteref">3</a></p>`))
  assert.equal(out.n, 3)
  assert.equal(out.sameEl, true)
  assert.deepEqual(out.parts, [{ index: 0, count: 3 }, { index: 1, count: 3 }, { index: 2, count: 3 }])
  assert.equal(out.keys, 3)
  assert.deepEqual(out.slots.flat(), [1, 2], '每个占位符只属于一块')
  assert.match(out.html, /<em>方轉過彎<\/em>，頂頭/)
  assert.match(out.html, /<a href="#n" epub:type="noteref">3<\/a>$/)
})

test('Kobo kepub: 每句一个 koboSpan 只当文字容器; 1.4 万字的一段拆成装得进上下文的块, 格式照留', async () => {
  // Standard Ebooks《傲慢与偏见》kepub 第 35 章的那一段 (K30 上报 LOCAL_LLM_TOO_LONG): 句子逐个包在相邻的 koboSpan 里, 中间没有空白
  const sentence = i => `<span id="kobo.12.${i}" class="koboSpan">The first mentioned was, that, regardless of the sentiments of either, I had detached him from your sister, number ${i}. </span>`
  const body = Array.from({ length: 120 }, (_, i) => sentence(i)).join('')
    + '<abbr epub:type="z3998:name-title"><span id="kobo.13.1" class="koboSpan">Mr.</span></abbr><span id="kobo.13.2" class="koboSpan"> Darcy was <i>very</i> sorry.</span>'
  const out = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml')
    return BT.segmentSection(doc, 0).map(({ seg }) => ({ source: seg.source, chars: seg.chars, slots: seg.slots, part: seg.part }))
  }, XHTML(`<p>${body}</p>`))
  assert.ok(out.length > 10, `拆成了 ${out.length} 块`)
  assert.ok(out.reduce((n, s) => n + s.chars, 0) > 14000)
  for (const s of out) {
    assert.ok(s.chars <= SEG_MAX_CHARS, `块过长: ${s.chars}`)
    assert.ok(s.slots.every(x => x.tag !== 'span'), 'koboSpan 不是格式')
    assert.ok(segFits({ ...s, key: segKey(s.source), section: 0, order: 0 }, 'zh-Hans'), '装得进上下文')
  }
  assert.match(out.at(-1).source, /Mr\. Darcy was <\d+>very<\/\d+> sorry\.$/, '真正的格式 (斜体) 仍是占位符')
})

test('中日文折行留下的空白不进原文, 英文词间空白保留', async () => {
  const segs = await roundTrip('<p>只是賈珍雖然此時心意滿足，但里面尤氏又犯了舊疾，不能料理事務\n，惟恐各誥命來往</p><p>“Yes.”\n“No,” he said.</p>')
  assert.deepEqual(segs.map(s => s.source), ['只是賈珍雖然此時心意滿足，但里面尤氏又犯了舊疾，不能料理事務，惟恐各誥命來往', '“Yes.” “No,” he said.'])
})

test('正文显示: 双语接在段末; 仅译文隐藏原文但节点不动; 关掉后原样还原', async () => {
  const out = await page.evaluate(() => {
    document.body.innerHTML = '<p id="p" style="font-size:20px;line-height:30px;margin:10px 0;text-indent:40px">“<em>You</em> want,” said <a href="#b">Mr. Bennet</a>.<img src="data:," alt="x"></p>'
    document.documentElement.style.fontSize = '10px'
    const el = document.getElementById('p')
    const original = el.innerHTML
    const nodes = [...el.childNodes]
    const [{ seg }] = BT.segmentSection(document, 0)
    const show = only => BT.showTranslations([{ el, content: BT.renderTranslation(seg, '<2>班纳特先生</2>说：“<1>你</1>想。”{3}', el), lang: 'zh-Hans', pending: false }], only)
    show(false)
    const span = el.lastElementChild
    const bilingual = { html: span.innerHTML, inert: span.hasAttribute('data-lr-inert'), only: el.hasAttribute('data-lr-tr-only'), select: getComputedStyle(span).userSelect }
    BT.clearTranslations(document)
    show(true)
    const s2 = el.lastElementChild
    const cs = getComputedStyle(s2)
    const translation = {
      only: el.hasAttribute('data-lr-tr-only'),
      sourceHidden: getComputedStyle(el.querySelector('em')).display === 'none' && getComputedStyle(el).fontSize === '0px',
      size: cs.fontSize, lineHeight: cs.lineHeight, indent: cs.textIndent, marginTop: cs.marginTop,
      sameNodes: nodes.every((n, i) => el.childNodes[i] === n),
      key: BT.segmentSection(document, 0)[0].seg.key === seg.key,
    }
    BT.clearTranslations(document)
    return { bilingual, translation, restored: el.innerHTML === original && !el.hasAttribute('data-lr-tr-only') }
  })
  assert.deepEqual(out.bilingual, { html: '<a href="#b">班纳特先生</a>说：“<em>你</em>想。”<img src="data:," alt="x">', inert: true, only: false, select: 'none' })
  assert.deepEqual(out.translation, { only: true, sourceHidden: true, size: '20px', lineHeight: '30px', indent: '40px', marginTop: '10px', sameNodes: true, key: true }, '译文用原文的字号 / 行高 / 缩进 / 段距')
  assert.equal(out.restored, true)
})

test('译文库契约: Dexie (真实 IndexedDB)', async () => {
  const res = await page.evaluate(async () => {
    const store = new BT.DexieTranslationStore(`test-${Math.random()}`)
    const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`) }
    return window.storageContract(store, eq)
  })
  assert.equal(res, 'ok')
})

test('删掉一本书的译文 (书籍信息) / 全部译文 (设置): 各语言的译文包与整本进度; 别的书、显示方式与「译成」不动', async () => {
  const res = await page.evaluate(async key => {
    const [h1, h2] = ['1'.repeat(64), '2'.repeat(64)]
    const sync = BTS.createDexieSyncStore()
    await sync.setHash('book-1', h1) // 翻过的书, 同步层记着文件指纹
    await sync.setHash('book-2', h2)
    const storage = await BTS.getStorage()
    const made = text => ({ text, engine: 'local:hy-mt3-1.8b-q4@p1', quality: 'exact', at: 1 })
    await storage.putTranslations(`${h1}|zh-Hans`, new Map([['v1:a', made('甲')], ['v1:b', made('乙')]]))
    await storage.putTranslations(`${h1}|ja`, new Map([['v1:a', made('こんにちは')]]))
    await storage.putTranslations(`${h2}|zh-Hans`, new Map([['v1:a', made('丙')]]))
    localStorage.setItem(key, JSON.stringify({
      'book-1': { view: 'translation', lang: 'zh-Hans', run: 'running', at: 1 },
      'book-2': { view: 'bilingual', lang: 'zh-Hans', run: 'paused', at: 1 },
    }))
    const before = await BTS.bookTranslationStats('book-1')
    await BTS.clearBookTranslations('book-1')
    const out = {
      before,
      after: await BTS.bookTranslationStats('book-1'),
      other: await BTS.bookTranslationStats('book-2'),
      // 没翻过的书: 不读文件算指纹, 直接没有
      unknown: await BTS.bookTranslationStats('never-translated'),
      records: JSON.parse(localStorage.getItem(key)),
      totalBefore: await BTS.savedTranslationStats(),
    }
    await BTS.clearAllTranslations()
    return { ...out, totalAfter: await BTS.savedTranslationStats(), recordsAfter: JSON.parse(localStorage.getItem(key)) }
  }, BOOK_RECORDS_KEY)
  assert.equal(res.before.count, 3, '各种语言合计')
  assert.deepEqual(res.after, { count: 0, bytes: 0 })
  assert.equal(res.other.count, 1, '别的书不动')
  assert.deepEqual(res.unknown, { count: 0, bytes: 0 })
  const { at, ...book1 } = res.records['book-1']
  assert.deepEqual(book1, { view: 'translation', lang: 'zh-Hans' }, '整本进度清掉, 显示方式与「译成」照旧')
  assert.ok(at > 1)
  assert.equal(res.records['book-2'].run, 'paused')
  assert.equal(res.totalBefore.count, 1)
  assert.deepEqual(res.totalAfter, { count: 0, bytes: 0 })
  assert.deepEqual(res.recordsAfter['book-2'], { view: 'bilingual', lang: 'zh-Hans', at: 1 }, '全部删除: 各书的整本进度清掉')
})
